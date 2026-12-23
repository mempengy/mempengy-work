import type { JobInfo } from '../../../../shared/ipc';

/** How long a job that succeeded stays in the line above the message box. */
export const PASSED_SHOWN_MS = 8000;

/**
 * What that line has to say about a chat's jobs: what is running, the latest failure nobody has seen, and a job that
 * has just succeeded. A job somebody stopped says nothing.
 */
export function summarizeJobs(jobs: JobInfo[], viewedIds: ReadonlySet<string>, now: number) {
  const latestFirst = [...jobs].sort((left, right) => (right.endedAt ?? 0) - (left.endedAt ?? 0));
  const running = jobs.filter((job) => job.status === 'running');
  const failed = latestFirst.find((job) => job.status === 'failed' && !viewedIds.has(job.id));
  const passed = latestFirst.find((job) => job.status === 'exited' && now - (job.endedAt ?? 0) < PASSED_SHOWN_MS);

  return { running, failed, passed };
}
