import { Loader2 } from 'lucide-preact'
import { useState } from 'preact/hooks'
import { useElapsed } from './use-elapsed'

export function ThinkingRow({ label, startedAt: propStartedAt }: { label: string; startedAt?: number }) {
  const [fallbackStart] = useState(() => Date.now())
  const secs = useElapsed(propStartedAt ?? fallbackStart, true)
  return (
    <div class="activity-row enter flex items-center gap-2 px-1 py-1 text-muted-foreground">
      <span class="activity-icon shrink-0 opacity-70">
        <Loader2 size={14} class="animate-spin text-primary" />
      </span>
      <span key={label} class="ticker-in shimmer font-medium">{label}</span>
      {secs >= 1 && <span class="text-xs tabular-nums text-muted-foreground/70">{secs}s</span>}
    </div>
  )
}
