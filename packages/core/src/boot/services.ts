import { join } from 'node:path';
import { currentAudience, runAsOwner } from '../ownership';
import type { EgressPolicy } from '../git-egress/egress';
import { GitServices } from '../git-egress/services';
import type { GitServersConfig } from '../git-hosting/admin-config';
import type { GitProvider } from '../git-hosting/contract';
import { GitHosting } from '../git-hosting/hosting';
import type { AppPaths } from '../paths';
import { NetworkApprovals } from '../agent/network-approvals';
import { tryElectron } from '../ipc/electron-ui';
import { JobManager } from '../jobs';
import { broadcast } from '../push';
import { SearchService } from '../search';
import type { Shutdown } from '../shutdown';
import { copy, theme } from '@mempengy/themes/active';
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

/** The background services the agent's tools work through. */
export function createServices(
  models: ProcessModels,
  shutdown: Shutdown,
  git: { paths: AppPaths; providers: readonly GitProvider[]; admin?: GitServersConfig; configProblem?: string; policy?: EgressPolicy },
  notify: (title: () => string, body: string) => void = defaultNotifyWhenAway
) {
  const { sandbox } = models;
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

  const hosting = new GitHosting({
    db: models.appDb,
    cipher: models.cipher,
    providers: git.providers,
    admin: git.admin,
    configProblem: git.configProblem,
    policy: git.policy,
    redirect: { kind: 'loopback' },
    appName: theme.brand.appName,
    // An app on someone's computer cannot keep a client secret from them: such servers are signed in to with a token.
    canKeepClientSecrets: false
  });
  const gitServices = new GitServices({
    hosting,
    authorityFolder: git.paths.private,
    bundleFolder: join(git.paths.shared, 'egress'),
    serviceEnv: (ownerId) => sandbox.serviceEnv(ownerId),
    ownerOfChat: (chatId) => models.threads.ownerOf(chatId),
    openExternal: (ownerId, url) => {
      const electron = tryElectron();
      if (electron) {
        void electron.shell.openExternal(url);
      } else {
        runAsOwner(ownerId, () => broadcast('app:openExternal', url));
      }
    },
    pushFlowEvent: (ownerId, event) => runAsOwner(ownerId, () => broadcast('gitHosting:authFlow', event)),
    pushChanged: (ownerId) => runAsOwner(ownerId, () => broadcast('gitHosting:changed', null))
  });
  shutdown.add('git-hosting', () => hosting.dispose());
  sandbox.useEgress(gitServices.localPort);

  const networkApprovals = new NetworkApprovals();
  gitServices.attachTo(networkApprovals);

  return { jobs, search, git: gitServices, networkApprovals };
}

export type Services = ReturnType<typeof createServices>;
