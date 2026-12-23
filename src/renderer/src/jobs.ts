import { signal } from '@preact/signals';
import type { JobEvent, JobInfo } from '../../shared/ipc';
import {} from './state';
import { setPane } from './layout';
import { openTab } from './tabs';
import { api } from './api';

/** Background jobs by id, pushed from main. */
export const jobs = signal<Record<string, JobInfo>>({});
export const jobsOf = (thread: string | null) =>
  Object.values(jobs.value)
    .filter((j) => j.threadId === thread && !j.isCleared)
    .sort((left, right) => right.startedAt - left.startedAt);
export const runningJobs = (thread: string | null) => jobsOf(thread).filter((j) => j.status === 'running').length;

export function onJobEvent(e: JobEvent) {
  jobs.value = { ...jobs.value, [e.job.id]: e.job };
  // The first job a task starts opens the tab, without taking focus from what the user is reading.
  if (e.type === 'started') {
    openTab(e.job.threadId, { kind: 'jobs' }, false);
    setPane(e.job.threadId, true);
  }
}

/** Load a task's jobs, for a window opened after they started. */
export async function loadJobs(thread: string) {
  const list = await api.jobs.list(thread);
  if (list?.length) {
    jobs.value = { ...jobs.value, ...Object.fromEntries(list.map((j) => [j.id, j])) };
  }
}

export const killJob = (id: string) => api.jobs.kill(id);
export const clearFinishedJobs = (thread: string) => api.jobs.clear(thread);

/** Ended jobs the user has opened: a failure among them is no longer news. */
export const viewedJobs = signal<ReadonlySet<string>>(new Set());
export const markJobViewed = (id: string) => (viewedJobs.value = new Set([...viewedJobs.value, id]));
