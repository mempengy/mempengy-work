import { Loader2 } from 'lucide-preact'
import { useState } from 'preact/hooks'
import { useElapsed } from './use-elapsed'

export function ThinkingRow({ label, startedAt: propStartedAt }: { label: string; startedAt?: number }) {
  const [fallbackStart] = useState(() => Date.now())
  const secs = useElapsed(propStartedAt ?? fallbackStart, true)
  return (
    <div class="enter flex items-center gap-2 px-1 py-1 text-[13px] text-muted-foreground">
      <Loader2 size={14} class="shrink-0 animate-spin text-primary opacity-70" />
      <span key={label} class="ticker-in shimmer font-medium">{label}</span>
      {secs >= 1 && <span class="text-xs tabular-nums text-muted-foreground/70">{secs}s</span>}
    </div>
  )
}
