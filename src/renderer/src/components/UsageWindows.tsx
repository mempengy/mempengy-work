import { RefreshCw } from 'lucide-preact'
import type { ProviderUsage, UsageWindow } from '../../../shared/ipc'
import { ago } from '@/state'
import { cn } from '@/lib/utils'

/** Formats a future reset timestamp as a short countdown (e.g. "Resets in 2h 15m"). */
export function formatResetIn(resetsAt?: number): string | null {
  if (!resetsAt) return null
  const diff = resetsAt - Date.now()
  if (diff <= 0) return 'Resetting…'
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return 'Resets in <1m'
  const hours = Math.floor(mins / 60)
  if (hours < 1) return `Resets in ${mins}m`
  const days = Math.floor(hours / 24)
  if (days < 1) return `Resets in ${hours}h ${mins % 60}m`
  return `Resets in ${days}d ${hours % 24}h`
}

const fmtCredits = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(1)}`

/** Formats raw used/limit figures for a usage window when the provider reports them. */
export function formatWindowDetail(w: UsageWindow): string | null {
  if (w.unit === 'credits') {
    if (w.used !== undefined && w.limit !== undefined) return `${fmtCredits(w.used)} / ${fmtCredits(w.limit)}`
    if (w.used !== undefined) return `${fmtCredits(w.used)} spent`
    return null
  }
  if (w.unit === 'tokens' && w.used !== undefined && w.limit !== undefined) {
    return `${w.used.toLocaleString()} / ${w.limit.toLocaleString()} tokens`
  }
  if (w.unit === 'requests' && w.used !== undefined && w.limit !== undefined) {
    return `${w.used.toLocaleString()} / ${w.limit.toLocaleString()} req`
  }
  if (w.status && w.status !== 'ok') return w.status.replace(/_/g, ' ')
  return null
}

export function windowSeverity(pct: number): 'danger' | 'warning' | 'normal' {
  if (pct > 90) return 'danger'
  if (pct > 80) return 'warning'
  return 'normal'
}

export function barTone(pct: number): string {
  const s = windowSeverity(pct)
  return s === 'danger' ? 'bg-danger' : s === 'warning' ? 'bg-warning' : 'bg-muted-foreground/70'
}

export function textTone(pct: number): string {
  const s = windowSeverity(pct)
  return s === 'danger' ? 'text-danger' : s === 'warning' ? 'text-warning' : 'text-muted-foreground'
}

/** Highest-usage window for a provider, used as the summary indicator in compact UI. */
export function peakWindow(usage: ProviderUsage | undefined): UsageWindow | undefined {
  if (!usage?.windows.length) return undefined
  return usage.windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a))
}

export function UsageWindowRows({
  usage,
  loading,
  onRefresh,
  compact = false
}: {
  usage: ProviderUsage | undefined
  loading: boolean
  onRefresh: () => void
  compact?: boolean
}) {
  const windows = usage?.windows ?? []
  return (
    <div class={cn('grid', compact ? 'gap-2.5' : 'gap-2')}>
      <div class="flex items-center justify-between gap-2">
        <span class="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Usage limits</span>
        <div class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          {usage && windows.length > 0 && <span>Updated {ago(usage.updatedAt)}</span>}
          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            aria-label="Refresh usage limits"
            title="Refresh usage limits"
            class="grid size-5 place-items-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw size={11} class={cn(loading && 'animate-spin')} />
          </button>
        </div>
      </div>

      {usage?.error && (
        <p class="text-xs text-danger/90">{usage.error}</p>
      )}

      {!usage?.error && windows.length === 0 && (
        <p class="text-xs text-muted-foreground">
          {loading
            ? 'Checking usage…'
            : usage?.source === 'headers'
              ? 'Send a message to see rate-limit usage.'
              : 'No usage limits reported yet.'}
        </p>
      )}

      {windows.map((w) => {
        const pct = Math.min(100, Math.max(0, Math.round(w.usedPercent)))
        const detail = formatWindowDetail(w)
        const reset = formatResetIn(w.resetsAt)
        const showBar = w.limit !== undefined || w.unit === 'percent' || w.usedPercent > 0
        return (
          <div key={w.id} class="grid gap-1">
            <div class="flex items-baseline justify-between gap-2 text-xs">
              <span class="font-medium text-foreground">{w.label}</span>
              <span class={cn('tabular-nums', textTone(pct))}>
                {showBar ? `${pct}%` : detail ?? '—'}
              </span>
            </div>
            {showBar && (
              <div class="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  class={cn('h-full rounded-full transition-[width] duration-500 ease-[var(--ease)]', barTone(pct))}
                  style={{ width: `${pct > 0 ? Math.max(2, pct) : 0}%` }}
                />
              </div>
            )}
            {(detail || reset) && (
              <div class="flex items-center justify-between gap-2 text-[11px] tabular-nums text-muted-foreground">
                <span>{showBar ? detail ?? '' : ''}</span>
                {reset && <span class="ml-auto">{reset}</span>}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
