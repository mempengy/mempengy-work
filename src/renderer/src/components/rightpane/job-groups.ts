import type { JobInfo } from '../../../../shared/ipc';

/** Jobs as the task list shows them: running ones in the order they are in, then ended ones, the latest first. */
export function groupJobs(jobs: JobInfo[]) {
  const running = jobs.filter((job) => job.status === 'running');
  const finished = jobs.filter((job) => job.status !== 'running').sort((left, right) => (right.endedAt ?? 0) - (left.endedAt ?? 0));

  return { running, finished };
}

/** Whether a job failed that the user has not looked at. */
export const hasUnseenFailure = (jobs: JobInfo[], viewedIds: ReadonlySet<string>) => jobs.some((job) => job.status === 'failed' && !viewedIds.has(job.id));
