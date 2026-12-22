import { ChevronRight } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import type { TokenTotals, UsageReport } from '../../../../shared/ipc';
import { api } from '@/api';
import { providerLabel } from '@/state';
import { cn } from '@/lib/utils';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible';
import { errText } from './shared';
import { copy } from '../../../../themes/active';
import { formatModelRef } from '../../../../shared/model-ref';

const RANGES = [7, 30, 90] as const;
/** Bottom of the stack first. */
const SERIES = [
  { key: 'input', label: copy.settings.usage.input, color: 'var(--series-1)' },
  { key: 'cached', label: copy.settings.usage.cached, color: 'var(--series-2)' },
  { key: 'output', label: copy.settings.usage.output, color: 'var(--series-3)' }
] as const;

const total = (t: TokenTotals) => t.input + t.cached + t.output;
const exact = (n: number) => n.toLocaleString();
const short = (n: number) => new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
const dayLabel = (day: string) => new Date(`${day}T00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** A round number at or above `n` for the top of the axis. */
function ceiling(n: number) {
  if (n <= 0) {
    return 1;
  }

  const unit = 10 ** Math.floor(Math.log10(n));

  return [1, 2, 4, 5, 10].map((m) => m * unit).find((v) => v >= n)!;
}

export function Usage() {
  const [range, setRange] = useState<(typeof RANGES)[number]>(30);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    const load = () =>
      void api.usage.daily(range).then(
        (r) => live && (setReport(r), setError('')),
        (e) => live && setError(errText(e))
      );
    load();
    window.addEventListener('focus', load);

    return () => {
      live = false;
      window.removeEventListener('focus', load);
    };
  }, [range]);

  if (error) {
    return (
      <p role="alert" class="text-xs text-danger">
        {error}
      </p>
    );
  }

  if (!report) {
    return <p class="text-xs text-muted-foreground">{copy.common.loading}</p>;
  }

  const sum: TokenTotals = { input: 0, cached: 0, output: 0, calls: 0, unreported: 0 };
  for (const d of report.days) {
    for (const k of Object.keys(sum) as (keyof TokenTotals)[]) {
      sum[k] += d[k];
    }
  }

  return (
    <div class="space-y-6">
      <div class="flex items-end justify-between gap-3">
        <div>
          <div class="text-2xl font-semibold tracking-tight" title={exact(total(sum))}>
            {short(total(sum))}
          </div>
          <div class="text-xs text-muted-foreground">{copy.settings.usage.totalFor(report.days.length)}</div>
        </div>
        <div role="group" aria-label={copy.settings.usage.range} class="flex gap-0.5 rounded-lg bg-muted p-0.5">
          {RANGES.map((r) => (
            <button
              key={r}
              aria-pressed={r === range}
              onClick={() => setRange(r)}
              class={cn('rounded-md px-2.5 py-1 text-xs text-muted-foreground', r === range && 'bg-card font-medium text-foreground shadow-card')}
            >
              {copy.settings.usage.days(r)}
            </button>
          ))}
        </div>
      </div>

      {sum.calls === 0 ? (
        <div class="rounded-lg border border-dashed px-4 py-10 text-center text-xs text-muted-foreground">{copy.settings.usage.empty}</div>
      ) : (
        <>
          <Chart days={report.days} />
          {sum.unreported > 0 && <p class="text-xs text-muted-foreground">{copy.settings.usage.unreported(exact(sum.unreported), exact(sum.calls))}</p>}
          <Totals
            title={copy.settings.usage.byModel}
            head={copy.settings.usage.model}
            rows={report.models.map((m) => ({
              ...m,
              key: formatModelRef({ provider: m.provider, id: m.model }),
              name: m.model,
              note: providerLabel(m.provider)
            }))}
          />
          <Collapsible>
            <CollapsibleTrigger class="group flex items-center gap-1 text-[13px] font-medium outline-none">
              <ChevronRight size={14} class="transition-transform group-data-[state=open]:rotate-90" />
              {copy.settings.usage.daily}
            </CollapsibleTrigger>
            <CollapsibleContent class="mt-2">
              <Totals
                head={copy.settings.usage.day}
                rows={[...report.days]
                  .reverse()
                  .filter((d) => d.calls)
                  .map((d) => ({ ...d, key: d.day, name: dayLabel(d.day) }))}
              />
            </CollapsibleContent>
          </Collapsible>
        </>
      )}
    </div>
  );
}

function Chart({ days }: { days: UsageReport['days'] }) {
  const [active, setActive] = useState<number | null>(null);
  const top = ceiling(Math.max(...days.map(total)));
  const every = Math.ceil(days.length / 6);
  const shown = active === null ? null : days[active];

  return (
    <figure aria-label={copy.settings.usage.perDay}>
      <ul class="mb-3 flex gap-4 text-xs text-muted-foreground">
        {SERIES.map((s) => (
          <li key={s.key} class="flex items-center gap-1.5">
            <span class="size-2 rounded-sm" style={{ background: s.color }} />
            {s.label}
          </li>
        ))}
      </ul>
      <div class="flex gap-2">
        <div class="flex h-44 w-10 shrink-0 flex-col justify-between text-right text-[11px] leading-none text-muted-foreground">
          <span class="-translate-y-1/2">{short(top)}</span>
          <span>{short(top / 2)}</span>
          <span class="translate-y-1/2">0</span>
        </div>
        <div class="relative min-w-0 flex-1" onMouseLeave={() => setActive(null)}>
          <div class="pointer-events-none absolute inset-x-0 top-0 h-44 border-y">
            <div class="h-1/2 border-b" />
          </div>
          <div class="relative flex h-44">
            {days.map((d, i) => (
              <button
                key={d.day}
                class={cn('flex min-w-0 flex-1 flex-col-reverse items-center gap-0.5 outline-none', active === i && 'bg-accent/60')}
                aria-label={`${dayLabel(d.day)}: ${SERIES.map((s) => `${s.label} ${exact(d[s.key])}`).join(', ')}`}
                onMouseEnter={() => setActive(i)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
              >
                {SERIES.filter((s) => d[s.key] > 0).map((s, n, all) => (
                  <span
                    key={s.key}
                    class={cn('min-h-px w-[70%] max-w-6 shrink-0', n === all.length - 1 && 'rounded-t')}
                    style={{ height: `${(d[s.key] / top) * 100}%`, background: s.color }}
                  />
                ))}
              </button>
            ))}
          </div>
          <div class="relative mt-1.5 h-4 text-[11px] text-muted-foreground">
            {days.map((d, i) =>
              // Counted back from today, so the last day is always named.
              (days.length - 1 - i) % every === 0 ? (
                <span
                  key={d.day}
                  class="absolute -translate-x-1/2 whitespace-nowrap"
                  style={{ left: `clamp(1.25rem, ${((i + 0.5) / days.length) * 100}%, calc(100% - 1.25rem))` }}
                >
                  {dayLabel(d.day)}
                </span>
              ) : null
            )}
          </div>
          {shown && (
            <div
              role="status"
              class="pointer-events-none absolute top-0 z-10 w-40 rounded-md border bg-popover px-2.5 py-2 text-xs shadow-popover"
              style={
                active! < days.length / 2 ? { left: `${((active! + 1) / days.length) * 100}%` } : { right: `${((days.length - active!) / days.length) * 100}%` }
              }
            >
              <div class="font-medium">{dayLabel(shown.day)}</div>
              {SERIES.map((s) => (
                <div key={s.key} class="mt-1 flex items-center gap-1.5">
                  <span class="size-2 rounded-sm" style={{ background: s.color }} />
                  <span class="flex-1 text-muted-foreground">{s.label}</span>
                  <span class="tabular-nums">{exact(shown[s.key])}</span>
                </div>
              ))}
              <div class="mt-1.5 flex justify-between border-t pt-1.5 font-medium">
                <span>{copy.settings.usage.total}</span>
                <span class="tabular-nums">{exact(total(shown))}</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </figure>
  );
}

function Totals({ title, head, rows }: { title?: string; head: string; rows: (TokenTotals & { key: string; name: string; note?: string })[] }) {
  return (
    <section>
      {title && <h4 class="mb-2 text-[13px] font-medium">{title}</h4>}
      <table class="w-full rounded-lg text-xs">
        <thead class="text-muted-foreground">
          <tr class="border-b">
            <th class="py-1.5 text-left font-medium">{head}</th>
            {[...SERIES.map((s) => s.label), copy.settings.usage.total].map((h) => (
              <th key={h} class="w-20 py-1.5 text-right font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} class="border-b last:border-0">
              <td class="max-w-0 truncate py-1.5 pr-2" title={r.name}>
                {r.name} {r.note && <span class="text-muted-foreground">{r.note}</span>}
              </td>
              {[...SERIES.map((s) => r[s.key]), total(r)].map((n, i) => (
                <td key={i} class="py-1.5 text-right tabular-nums" title={exact(n)}>
                  {r.unreported === r.calls ? <span class="text-muted-foreground">{copy.settings.usage.notReported}</span> : short(n)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
