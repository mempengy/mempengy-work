import { CircleCheck, CircleStop, CircleX, ExternalLink, Loader2, Square } from 'lucide-preact';
import { killJob } from '@/jobs';
import { openTab } from '@/tabs';
import { tabForAddress } from '@/contrib-host/registry';
import { ago, elapsed } from '@/lib/format';
import type { JobInfo } from '../../../../shared/ipc';
import { Button } from '../ui/button';
import { copy } from '../../../../themes/active';

/** Opens the page a job listens on, in the tab of whichever feature shows pages. */
function openPortTab(threadId: string, port: number | undefined) {
  const tab = port ? tabForAddress(`http://localhost:${port}`, threadId) : undefined;
  if (tab) {
    openTab(threadId, tab);
  }
}

export function JobIcon({ status }: { status: JobInfo['status'] }) {
  if (status === 'running') {
    return <Loader2 size={14} class="shrink-0 animate-spin text-primary motion-reduce:animate-none" />;
  }

  if (status === 'exited') {
    return <CircleCheck size={14} class="shrink-0 text-success" />;
  }

  return status === 'killed' ? <CircleStop size={14} class="shrink-0 text-muted-foreground" /> : <CircleX size={14} class="shrink-0 text-destructive" />;
}

export function statusText(job: JobInfo): string {
  if (job.status === 'running') {
    const time = elapsed(job.startedAt, null);

    return job.lastOutputAt ? copy.pane.jobs.runningFor(time, ago(job.lastOutputAt)) : copy.pane.jobs.silentFor(time);
  }

  const time = elapsed(job.startedAt, job.endedAt);
  const when = ago(job.endedAt ?? job.startedAt);
  if (job.status === 'exited') {
    return copy.pane.jobs.done(time, when);
  }

  return job.status === 'killed' ? copy.pane.jobs.stopped(time, when) : copy.pane.jobs.failed(job.exitCode ?? '?', time, when);
}

/** What can be done to a running job: open the port it serves, and stop it. */
export function JobActions({ job }: { job: JobInfo }) {
  if (job.status !== 'running') {
    return null;
  }

  return (
    <>
      {job.port && (
        <Button variant="ghost" size="sm" title={copy.pane.jobs.openPort(job.port)} onClick={() => openPortTab(job.threadId, job.port)}>
          <ExternalLink size={13} /> :{job.port}
        </Button>
      )}
      <Button variant="ghost" size="icon" title={copy.pane.jobs.stop} aria-label={copy.pane.jobs.stop} onClick={() => void killJob(job.id)}>
        <Square size={12} fill="currentColor" />
      </Button>
    </>
  );
}
