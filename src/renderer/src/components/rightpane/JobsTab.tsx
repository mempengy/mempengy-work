import { ChevronRight, ExternalLink, Square } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { activeId, activeThread } from '@/state';
import { openTab } from '@/tabs';
import { jobs, jobsOf, killJob, runningJobs } from '@/jobs';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { elapsed } from '@/lib/format';
import { JobOutput } from './JobOutput';
import { WorkersSection, useWorkers } from '../../workers/WorkersSection';
import { SubagentsSection } from '../../subagents/SubagentsSection';
import { delegationsOf, hasBackground } from '@/background';
import { copy } from '../../../../themes/active';

const delegationCount = (id: string | null) => delegationsOf(id).length;

export function JobsTab() {
  const id = activeId.value;
  const list = jobsOf(id);
  const hasWorkers = useWorkers(id).length > 0;
  const isCode = activeThread()?.mode === 'code';
  const [open, setOpen] = useState<string | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!runningJobs(id)) {
      return;
    }

    const t = setInterval(() => tick((n) => n + 1), 1000); // runtimes count up

    return () => clearInterval(t);
  }, [id, jobs.value]);

  return (
    <div class="scroll-y h-full p-3">
      {!hasWorkers && !hasBackground(id) && (
        <div class="flex h-full flex-col items-center justify-center gap-1 px-8 text-center">
          <div class="text-sm font-medium">{copy.pane.jobs.none}</div>
          <div class="text-xs text-muted-foreground">{copy.pane.jobs.noneDetail}</div>
        </div>
      )}
      {isCode && <WorkersSection />}
      <SubagentsSection />
      {list.length > 0 && (hasWorkers || delegationCount(id) > 0) && (
        <div class="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{copy.pane.jobs.commands}</div>
      )}
      {list.map((j) => (
        <div key={j.id}>
          <div class="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent">
            <button class="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => setOpen(open === j.id ? null : j.id)}>
              <ChevronRight size={12} class={cn('shrink-0 text-muted-foreground transition-transform', open === j.id && 'rotate-90')} />
              <span
                class={cn(
                  'size-2 shrink-0 rounded-full',
                  j.status === 'running'
                    ? 'animate-pulse bg-primary'
                    : j.status === 'exited'
                      ? 'bg-success'
                      : j.status === 'killed'
                        ? 'bg-muted-foreground'
                        : 'bg-destructive'
                )}
              />
              <span class="min-w-0 flex-1">
                <span class="block truncate">{j.name}</span>
                <span class="block truncate font-mono text-[11px] text-muted-foreground">{j.command}</span>
              </span>
            </button>
            <span class="shrink-0 text-[11px] text-muted-foreground">
              {j.status === 'running'
                ? elapsed(j.startedAt, null)
                : j.status === 'exited'
                  ? copy.pane.jobs.done(elapsed(j.startedAt, j.endedAt))
                  : j.status === 'killed'
                    ? copy.pane.jobs.stopped
                    : copy.pane.jobs.exit(j.exitCode ?? '?')}
            </span>
            {j.status === 'running' && j.port && id && (
              <Button
                variant="ghost"
                size="sm"
                class="h-6 gap-1 px-1.5 text-[11px]"
                title={copy.pane.jobs.openPort(j.port)}
                onClick={() => openTab(id, { kind: 'browser', id: `b_${Math.random().toString(16).slice(2, 8)}`, url: `http://localhost:${j.port}` })}
              >
                <ExternalLink size={11} /> :{j.port}
              </Button>
            )}
            {j.status === 'running' && (
              <Button variant="ghost" size="icon" class="size-6" title={copy.common.stop} aria-label={copy.pane.jobs.stop} onClick={() => void killJob(j.id)}>
                <Square size={11} fill="currentColor" />
              </Button>
            )}
          </div>
          {open === j.id && <JobOutput id={j.id} running={j.status === 'running'} />}
        </div>
      ))}
    </div>
  );
}
