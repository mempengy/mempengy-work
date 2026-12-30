import { Check, ChevronUp, Square, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { jobsOf, killJob, showJob, viewedJobs } from '@/jobs';
import { elapsed } from '@/lib/format';
import type { JobInfo } from '@mempengy/shared/ipc';
import { Button } from '../ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { summarizeJobs } from './job-summary';
import { copy } from '@mempengy/themes/active';

const ITEM_CLASS = 'flex min-w-0 items-center gap-1.5 text-left transition-colors hover:text-foreground';
/** In a narrow chat the names are cut shorter and the words after them are left to screen readers: the icon says the state. */
const NAME_CLASS = 'max-w-44 truncate @max-md:max-w-24';
const DETAIL_CLASS = 'shrink-0 @max-md:sr-only';

/** The one thing that moves here: slow and small, so it is not taken for the agent working. */
const RunningDot = () => <span className="size-1.5 shrink-0 rounded-full bg-primary motion-safe:animate-pulse" aria-hidden="true" />;

/** Several running jobs: a count that opens a short list of them. */
function RunningList({ jobs }: { jobs: JobInfo[] }) {
  const [isOpen, setOpen] = useState(false);

  return (
    <Popover open={isOpen} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button className={ITEM_CLASS} aria-label={copy.chat.background.several(jobs.length)}>
          <RunningDot />
          <span className="@max-md:hidden">{copy.chat.background.several(jobs.length)}</span>
          <span className="hidden @max-md:inline">{jobs.length}</span>
          <ChevronUp size={12} className="shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-64 p-1">
        {jobs.map((job) => (
          <div key={job.id} className="flex h-7 items-center gap-2 px-2 text-xs hover:bg-accent">
            <button
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
              title={job.command}
              onClick={() => {
                setOpen(false);
                showJob(job);
              }}
            >
              <RunningDot />
              <span className="min-w-0 flex-1 truncate">{job.name}</span>
              <span className="shrink-0 text-muted-foreground">{elapsed(job.startedAt, null)}</span>
            </button>
            <Button variant="ghost" size="icon-xs" aria-label={copy.chat.background.stop(job.name)} onClick={() => void killJob(job.id)}>
              <Square size={9} fill="currentColor" />
            </Button>
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function RunningItem({ jobs }: { jobs: JobInfo[] }) {
  if (jobs.length > 1) {
    return <RunningList jobs={jobs} />;
  }

  const [job] = jobs;

  return (
    <button className={ITEM_CLASS} title={copy.chat.background.view(job.name)} onClick={() => showJob(job)}>
      <RunningDot />
      <span className={NAME_CLASS}>{job.name}</span>
      <span className={`${DETAIL_CLASS} tabular-nums`}>{elapsed(job.startedAt, null)}</span>
    </button>
  );
}

function FailedItem({ job }: { job: JobInfo }) {
  return (
    <button className="flex min-w-0 items-center gap-1.5 text-left text-destructive hover:underline" title={job.errorLine} onClick={() => showJob(job)}>
      <X size={12} className="shrink-0" />
      <span className={NAME_CLASS}>{job.name}</span>
      <span className={DETAIL_CLASS}>{copy.chat.background.failed}</span>
    </button>
  );
}

function PassedItem({ job }: { job: JobInfo }) {
  return (
    <button className={ITEM_CLASS} onClick={() => showJob(job)}>
      <Check size={12} className="shrink-0 text-success" />
      <span className={NAME_CLASS}>{job.name}</span>
      <span className={DETAIL_CLASS}>{copy.chat.background.passed}</span>
    </button>
  );
}

/** What runs in the background of the open chat, on the right of the line above the message box. */
export function BackgroundStatus({ threadId }: { threadId: string }) {
  const { running, failed, passed } = summarizeJobs(jobsOf(threadId), viewedJobs.value, Date.now());
  const isTicking = running.length > 0 || !!passed;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!isTicking) {
      return;
    }

    const timer = setInterval(() => tick((count) => count + 1), 1000);

    return () => clearInterval(timer);
  }, [isTicking]);

  if (!running.length && !failed && !passed) {
    return null;
  }

  return (
    <div className="enter-soft mb-1.5 ml-auto flex h-7 min-w-0 shrink-0 items-center gap-3 px-2 text-xs text-muted-foreground">
      {failed && <FailedItem job={failed} />}
      {passed && <PassedItem job={passed} />}
      {running.length > 0 && <RunningItem jobs={running} />}
    </div>
  );
}
