import type { JobInfo } from '@mempengy/shared/ipc/chats';
import type { RemoteJobSource } from '../jobs';
import type { RemoteRuntime } from '../workspace/remote';
import { join } from 'node:path';
import { OverflowChannel } from '../cluster';
import { createDatabaseIdentityPersistence, createDatabaseRuntimeStore } from '../compute-store';
import { currentAudience, runAsOwner } from '../ownership';
import { PersonIdentities } from '../provisioning/identities';
import type { EgressPolicy } from '../git-egress/egress';
import { ComputeProvisioning } from '../provisioning/service';
import { GitServices } from '../git-egress/services';
import type { AppPaths } from '../paths';
import { RuntimeRegistry } from '../workspace/remote';
import { NetworkApprovals } from '../agent/network-approvals';
import { tryElectron } from '../ipc/electron-ui';
import { JobManager } from '../jobs';
import { broadcast } from '../push';
import { SearchService } from '../search';
import type { Shutdown } from '../shutdown';
import { copy } from '@mempengy/themes/active';
import type { ProcessModels } from './models';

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
export function watchRemoteJobs(runtimes: RuntimeRegistry, jobs: JobManager, ownerOfChat: (chatId: string) => string | undefined = () => undefined) {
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

  // A computer speaks for its owner only: what it says of a job in another user's chat is ignored.
  const isTheirs = (chatId: string | undefined, ownerId: string) => {
    const chatOwner = chatId === undefined ? undefined : ownerOfChat(chatId);

    return chatOwner === undefined || chatOwner === ownerId;
  };

  runtimes.onEvent((runtime, record, channel, payload) => {
    const source = sourceOf(runtime);
    const adopt = ({ job, reported }: { job: JobInfo; reported: boolean }) => {
      if (isTheirs(job.threadId, record.ownerId) && isTheirs(jobs.get(job.id)?.threadId, record.ownerId)) {
        jobs.adopt(job, source, reported);
      }
    };

    runAsOwner(record.ownerId, () => {
      if (channel === 'jobs') {
        adopt(payload as { job: JobInfo; reported: boolean });
      } else if (channel === 'jobs-snapshot') {
        const { jobs: listed } = payload as { jobs: { job: JobInfo; reported: boolean }[] };
        listed.forEach(adopt);
        jobs.settle(source, new Set(listed.map(({ job }) => job.id)));
      }
    });
  });
}

/** The background services the agent's tools work through. */
export function createServices(
  models: ProcessModels,
  shutdown: Shutdown,
  git: { paths: AppPaths; policy?: EgressPolicy },
  notify: (title: () => string, body: string) => void = defaultNotifyWhenAway
) {
  const { sandbox } = models;
  // A job is heard of by the user whose chat it is, and nobody else. It is told from a child process or a computer, with no request.
  const jobs = new JobManager((e) => {
    const ownerId = models.threads.ownerOf(e.job.threadId) ?? currentAudience()?.ownerId;
    if (!ownerId) {
      return;
    }

    runAsOwner(ownerId, () => {
      broadcast('jobs:event', e);
      // A job that ends while the user is elsewhere is worth a nudge.
      if (e.type === 'changed') {
        notify(() => jobTitle(e.job.status), e.job.name);
      }
    });
  }, sandbox);
  shutdown.add('jobs', () => jobs.killAll());
  const search = new SearchService();

  // The compute runtimes that dial in to serve a user's chats. A user with none is served by this machine.
  // What people's git credentials are, who may use them, and how they are put into a request: for commands here and on computers that join.
  const gitServices = new GitServices({
    db: models.appDb,
    cipher: models.cipher,
    authorityFolder: git.paths.private,
    bundleFolder: join(git.paths.shared, 'egress'),
    policy: git.policy,
    ownerOfChat: (chatId) => models.threads.ownerOf(chatId)
  });
  sandbox.useEgress(gitServices.localPort);
  const runtimes = new RuntimeRegistry({ egress: gitServices.handler }, createDatabaseRuntimeStore(models.appDb));
  gitServices.onChange = (ownerId) => runtimes.refreshEgress(ownerId);
  // With several servers on one database, each says which computers are connected to it, and hears when another's change.
  const cluster = models.cluster;
  if (cluster) {
    const notices = new OverflowChannel(models.appDb, cluster.notifications, 'pengy_runtimes');
    void runtimes.bindNode(cluster.nodeId, () => notices.publish(cluster.nodeId));
    const stop = notices.subscribe((origin) => {
      if (origin !== cluster.nodeId) {
        void runtimes.refresh().catch(() => undefined);
      }
    });
    shutdown.add('runtime notices', stop);
  }

  shutdown.add('runtimes', () => runtimes.revokeAll());
  watchRemoteJobs(runtimes, jobs, (chatId) => models.threads.ownerOf(chatId));

  const provisioning = new ComputeProvisioning(runtimes);
  provisioning.identities = new PersonIdentities(createDatabaseIdentityPersistence(models.appDb));
  shutdown.add('provisioning', () => provisioning.stopAll());
  const networkApprovals = new NetworkApprovals();
  gitServices.attachTo(networkApprovals);
  networkApprovals.bindProvision(() => provisioning.policy === 'ask');

  return { jobs, search, runtimes, git: gitServices, provisioning, networkApprovals };
}

export type Services = ReturnType<typeof createServices>;
