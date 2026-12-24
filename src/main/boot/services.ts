import { Notification } from 'electron';
import { NetworkApprovals } from '../agent/network-approvals';
import { scrubbedEnv } from '../sandbox';
import { JobManager } from '../jobs';
import { LspService } from '../lsp/service';
import { OfficeLive } from '../office-live';
import { broadcast, push } from '../push';
import { SearchService } from '../search';
import type { Shutdown } from '../shutdown';
import { copy } from '../../themes/active';
import { appWindows, mainWindow } from '../window';
import type { Models } from './models';

/** A notification, when the user is elsewhere and the system can show one. */
export function notifyWhenAway(title: () => string, body: string) {
  const win = mainWindow();
  if (win && !win.isFocused() && Notification.isSupported()) {
    new Notification({ title: title(), body }).show();
  }
}

function jobTitle(status: string): string {
  if (status === 'exited') {
    return copy.system.notifications.jobFinished;
  }

  return status === 'killed' ? copy.system.notifications.jobStopped : copy.system.notifications.jobFailed;
}

/** The background services the agent's tools work through. */
export function createServices({ sandbox, settings }: Models, shutdown: Shutdown) {
  const jobs = new JobManager((e) => {
    broadcast('jobs:event', e);
    // A job that ends while the user is elsewhere is worth a nudge.
    if (e.type === 'changed') {
      notifyWhenAway(() => jobTitle(e.job.status), e.job.name);
    }
  }, sandbox);
  shutdown.add('jobs', () => jobs.killAll());
  const search = new SearchService();
  // Language servers run in the same sandbox as shell commands, with no network.
  const lsp = new LspService({
    spawn: (cwd, command) => sandbox.spawn({ command, cwd, env: scrubbedEnv(), interactive: true }, cwd, { ...settings.sandbox, network: false })
  });
  shutdown.add('language servers', () => lsp.dispose());
  const officeLive = new OfficeLive((liveUpdate) => appWindows().filter((win) => push(win.webContents, 'office:live', liveUpdate)).length);

  return { jobs, search, lsp, officeLive, networkApprovals: new NetworkApprovals() };
}

export type Services = ReturnType<typeof createServices>;
