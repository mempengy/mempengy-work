import { ChevronRight, FileCode } from 'lucide-preact'
import { useState } from 'preact/hooks'
import { api } from '@/api'
import { cn } from '@/lib/utils'
import type { TurnChanges } from '../../../../shared/events'
import type { FileChange } from '../../../../shared/ipc'
import { DiffView } from '../rightpane/DiffView'

const SHOWN = 3
const num = (n: number) => n.toLocaleString('en-US')

/** A small bar of how much was added and removed: longer for a bigger change, split between green and red. */
function Bar({ additions, deletions }: { additions: number | null; deletions: number | null }) {
  const a = additions ?? 0
  const d = deletions ?? 0
  const total = a + d
  if (!total) return <span class="h-1.5 w-1.5 rounded-full bg-muted-foreground/40" />
  const width = Math.min(60, 6 + Math.log2(total + 1) * 6)
  return (
    <span class="flex h-1.5 overflow-hidden rounded-full" style={{ width: `${width}px` }}>
      {a > 0 && <span class="bg-success" style={{ width: `${(a / total) * 100}%` }} />}
      {d > 0 && <span class="bg-destructive" style={{ width: `${(d / total) * 100}%` }} />}
    </span>
  )
}

/** What a turn changed in the workspace. A file opens to show its diff. */
export function ChangesCard({ b, threadId }: { b: TurnChanges; threadId?: string }) {
  const [all, setAll] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [diffs, setDiffs] = useState<Record<string, FileChange | null>>({})
  const files = all ? b.files : b.files.slice(0, SHOWN)
  const toggle = (path: string) => {
    setOpen(open === path ? null : path)
    if (!threadId || path in diffs) return
    void api.files.turnChange(threadId, b.start, b.end, path).then((c) => setDiffs((d) => ({ ...d, [path]: c })))
  }
  return (
    <div class="enter-soft overflow-hidden rounded-xl border bg-card text-[13px]">
      <div class="flex items-baseline gap-2.5 border-b px-4 py-2.5">
        <span class="font-medium">Changed {b.files.length}{b.truncated ? '+' : ''} {b.files.length === 1 ? 'file' : 'files'}</span>
        <span class="font-mono text-xs text-success">+{num(b.additions)}</span>
        <span class="font-mono text-xs text-destructive">−{num(b.deletions)}</span>
        {b.files.length > SHOWN && (
          <button class="text-xs text-muted-foreground hover:text-foreground" onClick={() => setAll(!all)}>
            {all ? 'Hide changes' : 'View changes'}
          </button>
        )}
      </div>
      <div class="py-1">
        {files.map((f) => (
          <div key={f.path}>
            <button class="flex w-full items-center gap-2.5 px-4 py-1.5 text-left transition-colors hover:bg-accent/60" onClick={() => toggle(f.path)}>
              <FileCode size={13} class="shrink-0 text-muted-foreground" />
              <span class="min-w-0 flex-1 truncate">{f.path}</span>
              {f.status !== 'M' && <span class={cn('font-mono text-[11px]', f.status === 'A' ? 'text-success' : 'text-destructive')}>{f.status}</span>}
              <Bar additions={f.additions} deletions={f.deletions} />
              <ChevronRight size={12} class={cn('shrink-0 text-muted-foreground transition-transform', open === f.path && 'rotate-90')} />
            </button>
            {open === f.path && (diffs[f.path] ? <DiffView c={diffs[f.path]!} /> : f.path in diffs ? <div class="px-4 pb-2 text-xs text-muted-foreground">No text diff for this file.</div> : null)}
          </div>
        ))}
        {!all && b.files.length > SHOWN && (
          <button class="w-full px-4 py-1.5 text-left text-muted-foreground hover:text-foreground" onClick={() => setAll(true)}>
            Show {b.files.length - SHOWN} more
          </button>
        )}
        {b.truncated && all && <div class="px-4 py-1.5 text-xs text-muted-foreground">Some changes may not be listed.</div>}
      </div>
    </div>
  )
}
