import type { JobInfo } from '@mempengy/shared/ipc/chats';
import type { RemoteJobSource } from '../jobs';
import type { RemoteRuntime } from '../workspace/remote';
import { createDatabaseRuntimeStore } from '../compute-store';
import { RuntimeRegistry } from '../workspace/remote';
import { NetworkApprovals } from '../agent/network-approvals';
import { tryElectron } from '../ipc/electron-ui';
import { JobManager } from '../jobs';
import { broadcast } from '../push';
import { SearchService } from '../search';
import type { Shutdown } from '../shutdown';
import { copy } from '@mempengy/themes/active';
import type { Models } from './models';

function jobTitle(status: string): string {
  if (status === 'exited') {
    return copy.system.notifications.jobFinished;
  }

  return status === 'killed' ? copy.system.notifications.jobStopped : copy.system.notifications.jobFailed;
}

function defaultNotifyWhenAway(title: () => string, body: string) {
  const electron = tryElectron();
  if (!electron) {
    return;
  }

  const win = electron.BrowserWindow.getFocusedWindow() ?? electron.BrowserWindow.getAllWindows()[0];
  if (win && !win.isFocused() && electron.Notification.isSupported()) {
    new electron.Notification({ title: title(), body }).show();
  }
}

/** The jobs a compute runtime runs are kept in this server's job list too, so the panel, the notices and the agent's notes see them as they do the server's own. */
export function watchRemoteJobs(runtimes: RuntimeRegistry, jobs: JobManager) {
  const sources = new Map<RemoteRuntime, RemoteJobSource>();
  const sourceOf = (runtime: RemoteRuntime): RemoteJobSource => {
    let source = sources.get(runtime);
    if (!source) {
      const quietly = (work: Promise<unknown>) => void work.catch(() => undefined);
      source = {
        kill: (id) => quietly(runtime.workspace.jobs.kill(id)),
        killThread: (threadId) => quietly(runtime.workspace.jobs.killThread(threadId)),
        output: (id, from) => runtime.workspace.jobs.output(id, from),
        markTold: (ids) => quietly(runtime.workspace.jobs.markTold(ids))
      };
      sources.set(runtime, source);
    }

    return source;
  };

  runtimes.onEvent((runtime, _record, channel, payload) => {
    const source = sourceOf(runtime);
    if (channel === 'jobs') {
      const { job, reported } = payload as { job: JobInfo; reported: boolean };
      jobs.adopt(job, source, reported);
    } else if (channel === 'jobs-snapshot') {
      const { jobs: listed } = payload as { jobs: { job: JobInfo; reported: boolean }[] };
      listed.forEach(({ job, reported }) => jobs.adopt(job, source, reported));
      jobs.settle(source, new Set(listed.map(({ job }) => job.id)));
    }
  });
}

/** The background services the agent's tools work through. */
export function createServices(models: Models, shutdown: Shutdown, notify: (title: () => string, body: string) => void = defaultNotifyWhenAway) {
  const { sandbox } = models;
  const jobs = new JobManager((e) => {
    broadcast('jobs:event', e);
    // A job that ends while the user is elsewhere is worth a nudge.
    if (e.type === 'changed') {
      notify(() => jobTitle(e.job.status), e.job.name);
    }
  }, sandbox);
  shutdown.add('jobs', () => jobs.killAll());
  const search = new SearchService();

  // The compute runtimes that dial in to serve a user's chats. A user with none is served by this machine.
  const runtimes = new RuntimeRegistry({}, createDatabaseRuntimeStore(models.appDb));
  shutdown.add('runtimes', () => runtimes.revokeAll());
  watchRemoteJobs(runtimes, jobs);

  return { jobs, search, runtimes, networkApprovals: new NetworkApprovals() };
}

export type Services = ReturnType<typeof createServices>;
