import { diffLines } from '@/lib/diff'
import type { FileChange } from '../../../../shared/ipc'
import { cn } from '@/lib/utils'

export function DiffView({ c }: { c: FileChange }) {
  const lines = diffLines(c.before, c.after)
  return (
    <pre class="enter-soft mx-2 mb-2 max-h-72 overflow-auto rounded-md border bg-muted/40 py-1 font-mono text-[11px] leading-5 select-text">
      {lines.map((l, i) => (
        <div key={i} class={cn('whitespace-pre px-2', l.kind === '+' && 'bg-success/15 text-success', l.kind === '-' && 'bg-destructive/15 text-destructive')}>
          {l.kind}{' '}{l.text}
        </div>
      ))}
    </pre>
  )
}
