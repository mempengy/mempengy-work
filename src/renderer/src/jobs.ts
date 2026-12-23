import { signal } from '@preact/signals';
import type { JobEvent, JobInfo } from '../../shared/ipc';
import {} from './state';
import { setPane } from './layout';
import { openTab } from './tabs';
import { api } from './api';
import { onSend } from './chat-sends';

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

// Sending a message moves on from a failure: it has been in view above the box.
onSend((thread) => {
  const failed = jobsOf(thread).filter((job) => job.status === 'failed');
  if (failed.length) {
    viewedJobs.value = new Set([...viewedJobs.value, ...failed.map((job) => job.id)]);
  }
});

/** A job the Background tasks tab has been asked to show. */
export const requestedJobId = signal<string | null>(null);

export function showJob(job: JobInfo) {
  requestedJobId.value = job.id;
  openTab(job.threadId, { kind: 'jobs' });
  setPane(job.threadId, true);
}
