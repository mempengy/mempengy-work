import { ChevronRight, Square } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import { activeId } from '@/state'
import { jobs, jobsOf, killJob, runningJobs } from '@/jobs'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { elapsed } from '@/lib/format'
import { JobOutput } from './JobOutput'

export function JobsTab() {
  const id = activeId.value
  const list = jobsOf(id)
  const [open, setOpen] = useState<string | null>(null)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!runningJobs(id)) return
    const t = setInterval(() => tick((n) => n + 1), 1000) // runtimes count up
    return () => clearInterval(t)
  }, [id, jobs.value])
  return (
    <div class="scroll-y h-full p-3">
      {list.length === 0 && (
        <div class="flex h-full flex-col items-center justify-center gap-1 px-8 text-center">
          <div class="text-sm font-medium">No background tasks</div>
          <div class="text-xs text-muted-foreground">Long commands the agent starts, such as builds, tests and dev servers, show up here while they run.</div>
        </div>
      )}
      {list.map((j) => (
        <div key={j.id}>
          <div class="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent">
            <button class="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => setOpen(open === j.id ? null : j.id)}>
              <ChevronRight size={12} class={cn('shrink-0 text-muted-foreground transition-transform', open === j.id && 'rotate-90')} />
              <span class={cn('size-2 shrink-0 rounded-full', j.status === 'running' ? 'animate-pulse bg-primary' : j.status === 'exited' ? 'bg-success' : j.status === 'killed' ? 'bg-muted-foreground' : 'bg-destructive')} />
              <span class="min-w-0 flex-1">
                <span class="block truncate">{j.name}</span>
                <span class="block truncate font-mono text-[11px] text-muted-foreground">{j.command}</span>
              </span>
            </button>
            <span class="shrink-0 text-[11px] text-muted-foreground">{j.status === 'running' ? elapsed(j.startedAt, null) : j.status === 'exited' ? `done · ${elapsed(j.startedAt, j.endedAt)}` : j.status === 'killed' ? 'stopped' : `exit ${j.exitCode ?? '?'}`}</span>
            {j.status === 'running' && (
              <Button variant="ghost" size="icon" class="size-6" title="Stop" aria-label="Stop job" onClick={() => void killJob(j.id)}>
                <Square size={11} fill="currentColor" />
              </Button>
            )}
          </div>
          {open === j.id && <JobOutput id={j.id} running={j.status === 'running'} />}
        </div>
      ))}
    </div>
  )
}
