import { ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { TokenTotals, UsageReport } from '@mempengy/shared/ipc';
import { useSettingsScope } from '../../state/settings-scope';
import { cn } from '@/lib/utils';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible';
import { errText } from './shared';
import { copy } from '@mempengy/themes/active';
import { formatModelRef, modelLabel } from '@mempengy/shared/model-ref';

const RANGES = [7, 30, 90] as const;
/** Bottom of the stack first. */
const SERIES = [
  { key: 'input', label: copy.settings.usage.input, color: 'var(--series-1)' },
  { key: 'cached', label: copy.settings.usage.cached, color: 'var(--series-2)' },
  { key: 'output', label: copy.settings.usage.output, color: 'var(--series-3)' }
] as const;

const total = (totals: TokenTotals) => totals.input + totals.cached + totals.output;
const exact = (count: number) => count.toLocaleString();
const short = (count: number) => new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(count);
const dayLabel = (day: string) => new Date(`${day}T00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** A round number at or above `n` for the top of the axis. */
function ceiling(highest: number) {
  if (highest <= 0) {
    return 1;
  }

  const unit = 10 ** Math.floor(Math.log10(highest));

  return [1, 2, 4, 5, 10].map((multiple) => multiple * unit).find((step) => step >= highest)!;
}

function useUsageReport(range: number) {
  const { api } = useSettingsScope();
  const [report, setReport] = useState<UsageReport | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    const load = () =>
      void api.usage.daily(range).then(
        (next) => live && (setReport(next), setError('')),
        (e) => live && setError(errText(e))
      );
    load();
    window.addEventListener('focus', load);

    return () => {
      live = false;
      window.removeEventListener('focus', load);
    };
  }, [range, api]);

  return { report, error };
}

function sumDays(days: UsageReport['days']) {
  const sum: TokenTotals = { input: 0, cached: 0, output: 0, calls: 0, unreported: 0 };
  for (const day of days) {
    for (const key of Object.keys(sum) as (keyof TokenTotals)[]) {
      sum[key] += day[key];
    }
  }

  return sum;
}

function UsageDetails({ report, sum }: { report: UsageReport; sum: TokenTotals }) {
  const { settings, providerLabel } = useSettingsScope();
  if (sum.calls === 0) {
    return <div className="rounded-lg border border-dashed px-4 py-10 text-center text-xs text-muted-foreground">{copy.settings.usage.empty}</div>;
  }

  return (
    <>
      <Chart days={report.days} />
      {sum.unreported > 0 && <p className="text-xs text-muted-foreground">{copy.settings.usage.unreported(exact(sum.unreported), exact(sum.calls))}</p>}
      <Totals
        title={copy.settings.usage.byModel}
        head={copy.settings.usage.model}
        rows={report.models.map((model) => ({
          ...model,
          key: formatModelRef({ provider: model.provider, id: model.model }),
          name: modelLabel(settings.value?.models ?? [], formatModelRef({ provider: model.provider, id: model.model })),
          note: providerLabel(model.provider)
        }))}
      />
      <Collapsible>
        <CollapsibleTrigger className="group flex items-center gap-1 text-[13px] font-medium outline-none">
          <ChevronRight size={14} className="transition-transform group-data-[state=open]:rotate-90" />
          {copy.settings.usage.daily}
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-2">
          <Totals
            head={copy.settings.usage.day}
            rows={[...report.days]
              .reverse()
              .filter((day) => day.calls)
              .map((day) => ({ ...day, key: day.day, name: dayLabel(day.day) }))}
          />
        </CollapsibleContent>
      </Collapsible>
    </>
  );
}

export function Usage() {
  const [range, setRange] = useState<(typeof RANGES)[number]>(30);
  const { report, error } = useUsageReport(range);
  if (error) {
    return (
      <p role="alert" className="text-xs text-danger">
        {error}
      </p>
    );
  }

  if (!report) {
    return <p className="text-xs text-muted-foreground">{copy.common.loading}</p>;
  }

  const sum = sumDays(report.days);

  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between gap-3">
        <div>
          <div className="text-2xl font-semibold tracking-tight" title={exact(total(sum))}>
            {short(total(sum))}
          </div>
          <div className="text-xs text-muted-foreground">{copy.settings.usage.totalFor(report.days.length)}</div>
        </div>
        <div role="group" aria-label={copy.settings.usage.range} className="flex gap-0.5 rounded-lg bg-muted p-0.5">
          {RANGES.map((rangeOption) => (
            <button
              key={rangeOption}
              aria-pressed={rangeOption === range}
              onClick={() => setRange(rangeOption)}
              className={cn('rounded-md px-2.5 py-1 text-xs text-muted-foreground', rangeOption === range && 'bg-card font-medium text-foreground shadow-card')}
            >
              {copy.settings.usage.days(rangeOption)}
            </button>
          ))}
        </div>
      </div>

      <UsageDetails report={report} sum={sum} />
    </div>
  );
}

/** The numbers of the day under the pointer, on whichever side of it has room. */
function DayTooltip({ shown, index, count }: { shown: UsageReport['days'][number]; index: number; count: number }) {
  return (
    <div
      role="status"
      className="pointer-events-none absolute top-0 z-10 w-40 rounded-md border bg-popover px-2.5 py-2 text-xs shadow-popover"
      style={index < count / 2 ? { left: `${((index + 1) / count) * 100}%` } : { right: `${((count - index) / count) * 100}%` }}
    >
      <div className="font-medium">{dayLabel(shown.day)}</div>
      {SERIES.map((series) => (
        <div key={series.key} className="mt-1 flex items-center gap-1.5">
          <span className="size-2 rounded-sm" style={{ background: series.color }} />
          <span className="flex-1 text-muted-foreground">{series.label}</span>
          <span className="tabular-nums">{exact(shown[series.key])}</span>
        </div>
      ))}
      <div className="mt-1.5 flex justify-between border-t pt-1.5 font-medium">
        <span>{copy.settings.usage.total}</span>
        <span className="tabular-nums">{exact(total(shown))}</span>
      </div>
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
      <ul className="mb-3 flex gap-4 text-xs text-muted-foreground">
        {SERIES.map((series) => (
          <li key={series.key} className="flex items-center gap-1.5">
            <span className="size-2 rounded-sm" style={{ background: series.color }} />
            {series.label}
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <div className="flex h-44 w-10 shrink-0 flex-col justify-between text-right text-[11px] leading-none text-muted-foreground">
          <span className="-translate-y-1/2">{short(top)}</span>
          <span>{short(top / 2)}</span>
          <span className="translate-y-1/2">0</span>
        </div>
        <div className="relative min-w-0 flex-1" onMouseLeave={() => setActive(null)}>
          <div className="pointer-events-none absolute inset-x-0 top-0 h-44 border-y">
            <div className="h-1/2 border-b" />
          </div>
          <div className="relative flex h-44">
            {days.map((day, i) => (
              <button
                key={day.day}
                className={cn('flex min-w-0 flex-1 flex-col-reverse items-center gap-0.5 outline-none', active === i && 'bg-accent/60')}
                aria-label={`${dayLabel(day.day)}: ${SERIES.map((series) => `${series.label} ${exact(day[series.key])}`).join(', ')}`}
                onMouseEnter={() => setActive(i)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
              >
                {SERIES.filter((series) => day[series.key] > 0).map((segment, series, all) => (
                  <span
                    key={segment.key}
                    className={cn('min-h-px w-[70%] max-w-6 shrink-0', series === all.length - 1 && 'rounded-t')}
                    style={{ height: `${(day[segment.key] / top) * 100}%`, background: segment.color }}
                  />
                ))}
              </button>
            ))}
          </div>
          <div className="relative mt-1.5 h-4 text-[11px] text-muted-foreground">
            {days.map((day, i) =>
              // Counted back from today, so the last day is always named.
              (days.length - 1 - i) % every === 0 ? (
                <span
                  key={day.day}
                  className="absolute -translate-x-1/2 whitespace-nowrap"
                  style={{ left: `clamp(1.25rem, ${((i + 0.5) / days.length) * 100}%, calc(100% - 1.25rem))` }}
                >
                  {dayLabel(day.day)}
                </span>
              ) : null
            )}
          </div>
          {shown && <DayTooltip shown={shown} index={active!} count={days.length} />}
        </div>
      </div>
    </figure>
  );
}

function Totals({ title, head, rows }: { title?: string; head: string; rows: (TokenTotals & { key: string; name: string; note?: string })[] }) {
  return (
    <section>
      {title && <h4 className="mb-2 text-[13px] font-medium">{title}</h4>}
      <table className="w-full rounded-lg text-xs">
        <thead className="text-muted-foreground">
          <tr className="border-b">
            <th className="py-1.5 text-left font-medium">{head}</th>
            {[...SERIES.map((series) => series.label), copy.settings.usage.total].map((heading) => (
              <th key={heading} className="w-20 py-1.5 text-right font-medium">
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-b last:border-0">
              <td className="max-w-0 truncate py-1.5 pr-2" title={row.name}>
                {row.name} {row.note && <span className="text-muted-foreground">{row.note}</span>}
              </td>
              {[...SERIES.map((series) => row[series.key]), total(row)].map((count, i) => (
                <td key={i} className="py-1.5 text-right tabular-nums" title={exact(count)}>
                  {row.unreported === row.calls ? <span className="text-muted-foreground">{copy.settings.usage.notReported}</span> : short(count)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
