import { ExternalLink, RefreshCw } from 'lucide-react';
import type { ProviderUsage, UsageWindow } from '@mempengy/shared/ipc';
import { ago } from '@/state';
import { cn } from '@/lib/utils';
import { copy } from '@mempengy/themes/active';

/** Formats a future reset timestamp as a short countdown (e.g. "Resets in 2h 15m"). */
export function formatResetIn(resetsAt?: number): string | null {
  if (!resetsAt) {
    return null;
  }

  const diff = resetsAt - Date.now();
  if (diff <= 0) {
    return copy.usage.resetting;
  }

  const mins = Math.floor(diff / 60_000);
  if (mins < 1) {
    return copy.usage.resetsSoon;
  }

  const hours = Math.floor(mins / 60);
  if (hours < 1) {
    return copy.usage.resetsMinutes(mins);
  }

  const days = Math.floor(hours / 24);
  if (days < 1) {
    return copy.usage.resetsHours(hours, mins % 60);
  }

  return copy.usage.resetsDays(days, hours % 24);
}

const fmtCredits = (amount: number) => `$${amount < 10 ? amount.toFixed(2) : amount.toFixed(1)}`;

/** Formats raw used/limit figures for a usage window when the provider reports them. */
export function formatWindowDetail(usageWindow: UsageWindow): string | null {
  if (usageWindow.unit === 'credits') {
    if (usageWindow.used !== undefined && usageWindow.limit !== undefined) {
      return `${fmtCredits(usageWindow.used)} / ${fmtCredits(usageWindow.limit)}`;
    }

    if (usageWindow.used !== undefined) {
      return copy.usage.spent(fmtCredits(usageWindow.used));
    }

    return null;
  }

  if (usageWindow.unit === 'tokens' && usageWindow.used !== undefined && usageWindow.limit !== undefined) {
    return copy.usage.tokens(usageWindow.used.toLocaleString(), usageWindow.limit.toLocaleString());
  }

  if (usageWindow.unit === 'requests' && usageWindow.used !== undefined && usageWindow.limit !== undefined) {
    return copy.usage.requests(usageWindow.used.toLocaleString(), usageWindow.limit.toLocaleString());
  }

  if (usageWindow.status && usageWindow.status !== 'ok') {
    return usageWindow.status.replace(/_/g, ' ');
  }

  return null;
}

export function windowSeverity(pct: number): 'danger' | 'warning' | 'normal' {
  if (pct > 90) {
    return 'danger';
  }

  if (pct > 80) {
    return 'warning';
  }

  return 'normal';
}

const BAR_TONES: Record<string, string> = { danger: 'bg-danger', warning: 'bg-warning' };
const TEXT_TONES: Record<string, string> = { danger: 'text-danger', warning: 'text-warning' };

export function barTone(pct: number): string {
  return BAR_TONES[windowSeverity(pct)] ?? 'bg-muted-foreground/70';
}

export function textTone(pct: number): string {
  return TEXT_TONES[windowSeverity(pct)] ?? 'text-muted-foreground';
}

/** Highest-usage window for a provider, used as the summary indicator in compact UI. */
export function peakWindow(usage: ProviderUsage | undefined): UsageWindow | undefined {
  if (!usage?.windows.length) {
    return undefined;
  }

  return usage.windows.reduce((highest, usageWindow) => (usageWindow.usedPercent > highest.usedPercent ? usageWindow : highest));
}

function UsageWindowRow({ usageWindow }: { usageWindow: UsageWindow }) {
  const pct = Math.min(100, Math.max(0, Math.round(usageWindow.usedPercent)));
  const detail = formatWindowDetail(usageWindow);
  const reset = formatResetIn(usageWindow.resetsAt);
  const showBar = usageWindow.limit !== undefined || usageWindow.unit === 'percent' || usageWindow.usedPercent > 0;

  return (
    <div className="grid gap-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-foreground">{usageWindow.label}</span>
        <span className={cn('tabular-nums', textTone(pct))}>{showBar ? `${pct}%` : (detail ?? '—')}</span>
      </div>
      {showBar && (
        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className={cn('h-full rounded-full transition-[width] duration-500 ease-[var(--ease)]', barTone(pct))}
            style={{ width: `${pct > 0 ? Math.max(2, pct) : 0}%` }}
          />
        </div>
      )}
      {(detail || reset) && (
        <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums text-muted-foreground">
          <span>{showBar ? (detail ?? '') : ''}</span>
          {reset && <span className="ml-auto">{reset}</span>}
        </div>
      )}
    </div>
  );
}

/** Whether the provider cannot say how much was used. The meter then shows an unknown share, not an empty one. */
export const isUsageUnreported = (usage: ProviderUsage | undefined): boolean => usage?.source === 'none';

function UsageHeading({ usage, loading, onRefresh }: { usage: ProviderUsage | undefined; loading: boolean; onRefresh: () => void }) {
  const hasWindows = !!usage?.windows.length;
  if (isUsageUnreported(usage)) {
    return <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{copy.usage.title}</span>;
  }

  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{copy.usage.title}</span>
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        {usage && hasWindows && <span>{copy.usage.updated(ago(usage.updatedAt))}</span>}
        <button
          type="button"
          disabled={loading}
          onClick={onRefresh}
          aria-label={copy.usage.refresh}
          title={copy.usage.refresh}
          className="grid size-5 place-items-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
        >
          <RefreshCw size={11} className={cn(loading && 'animate-spin')} />
        </button>
      </div>
    </div>
  );
}

/** What to say when there are no windows: the provider's own note, or that a message must be sent first, or that nothing is reported. */
function emptyUsageNote(usage: ProviderUsage | undefined): string {
  if (usage?.note) {
    return usage.note;
  }

  return usage?.source === 'headers' ? copy.usage.sendFirst : copy.usage.none;
}

function ManageUsageLink({ url }: { url: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="flex w-fit items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      {copy.usage.manage}
      <ExternalLink size={12} />
    </a>
  );
}

export function UsageWindowRows({
  usage,
  loading,
  onRefresh,
  manageUrl,
  compact = false
}: {
  usage: ProviderUsage | undefined;
  loading: boolean;
  onRefresh: () => void;
  /** Where the provider lets the user manage their usage. */
  manageUrl?: string;
  compact?: boolean;
}) {
  const windows = usage?.windows ?? [];
  const emptyNote = emptyUsageNote(usage);

  return (
    <div className={cn('grid', compact ? 'gap-2.5' : 'gap-2')}>
      <UsageHeading usage={usage} loading={loading} onRefresh={onRefresh} />

      {usage?.error && <p className="text-xs text-danger/90">{usage.error}</p>}

      {!usage?.error && windows.length === 0 && <p className="text-xs text-muted-foreground">{loading ? copy.usage.checking : emptyNote}</p>}

      {windows.map((usageWindow) => (
        <UsageWindowRow key={usageWindow.id} usageWindow={usageWindow} />
      ))}

      {manageUrl && <ManageUsageLink url={manageUrl} />}
    </div>
  );
}
