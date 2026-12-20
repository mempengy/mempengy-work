import { Loader2, GitBranch } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import { api } from '@/api'
import { activeId, refreshThreads, selectThread } from '@/state'
import type { WorkerInfo, WorkerStatus } from '../../../../shared/ipc'
import { cn } from '@/lib/utils'

const LABEL: Record<WorkerStatus, string> = { running: 'Working', done: 'Finished', failed: 'Failed', stopped: 'Stopped', interrupted: 'Interrupted', merged: 'Merged', discarded: 'Discarded' }
const TONE: Partial<Record<WorkerStatus, string>> = { running: 'text-primary', done: 'text-success', failed: 'text-destructive', interrupted: 'text-warning', stopped: 'text-warning' }

/** The background workers a code chat started: each is a chat of its own, in its own git worktree. Shown only when there are some. */
export function WorkersSection() {
  const id = activeId.value
  const [rows, setRows] = useState<WorkerInfo[]>([])
  useEffect(() => {
    let dead = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let known = 0
    const load = async () => {
      if (!id) return
      const next = await api.workers.list(id).catch(() => [] as WorkerInfo[])
      if (dead) return
      setRows(next)
      // A new worker is a new chat in the sidebar.
      if (next.length !== known) {
        known = next.length
        void refreshThreads()
      }
      // Keep watching while one is working: its status changes without anything here being touched.
      if (next.some((w) => w.status === 'running')) timer = setTimeout(load, 3000)
    }
    void load()
    return () => {
      dead = true
      if (timer) clearTimeout(timer)
    }
  }, [id])
  const shown = rows.filter((w) => w.status !== 'merged' && w.status !== 'discarded')
  if (!shown.length) return null
  return (
    <div class="mb-3">
      <div class="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Workers</div>
      {shown.map((w) => (
        <button key={w.threadId} class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent" title={w.summary || w.branch} onClick={() => void selectThread(w.threadId)}>
          {w.status === 'running' ? <Loader2 size={12} class="shrink-0 animate-spin text-primary" /> : <GitBranch size={12} class="shrink-0 text-muted-foreground" />}
          <span class="min-w-0 flex-1 truncate">{w.name}</span>
          <span class={cn('shrink-0 text-[11px]', TONE[w.status] ?? 'text-muted-foreground')}>{LABEL[w.status]}</span>
        </button>
      ))}
    </div>
  )
}
