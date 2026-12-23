import type { BrowserAccess } from '../browser/access';
import { threadSandbox } from '../thread-sandbox';
import type { Models } from './models';
import type { Services } from './services';
import type { Stores } from './stores';

/** What a chat's browser tabs may reach on this machine: its jobs' ports and its folders' files. */
export function browserAccess({ settings, threads, sandbox }: Models, { projects, rootOfThread }: Stores, services: Services): BrowserAccess {
  const sandboxOf = threadSandbox(settings, threads);

  return {
    listeningPorts: (threadId) => services.jobs.listeningPorts(threadId),
    isOffline: (threadId) => {
      const { enabled, network } = sandboxOf(threadId);

      return enabled && !network && !services.networkApprovals.isAllowed(threadId);
    },
    rootsOf: (threadId) => {
      const root = rootOfThread(threadId);

      return root ? [root, ...projects.foldersOf(threadId).folders] : [];
    },
    deniedPaths: sandbox.deniedPaths
  };
}
