import { Sparkles } from 'lucide-preact'
import { useState } from 'preact/hooks'
import { Dots } from '../ui/motion'
import { useElapsed } from './use-elapsed'

export function ThinkingRow({ label }: { label: string }) {
  const [startedAt] = useState(() => Date.now())
  const secs = useElapsed(startedAt, true)
  return (
    <div class="enter flex items-center gap-2 text-xs text-muted-foreground">
      <Sparkles size={13} class="animate-pulse text-primary" />
      <span class="shimmer font-medium">{label}</span>
      {secs >= 1 && <span class="tabular-nums text-muted-foreground/70">{secs}s</span>}
      <Dots />
    </div>
  )
}
