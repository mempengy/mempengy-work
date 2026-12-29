import type { LocalAccess } from '../contrib-host/types';
import { threadSandbox } from '../thread-sandbox';
import type { Models } from './models';
import type { Services } from './services';
import type { Stores } from './stores';

/** What a chat's pages may reach on this machine: its jobs' ports and its folders' files. */
export function localAccessOf(
  { settings, threads, sandbox }: Pick<Models, 'settings' | 'threads' | 'sandbox'>,
  { projects, rootOfThread }: Pick<Stores, 'projects' | 'rootOfThread'>,
  services: Pick<Services, 'jobs' | 'networkApprovals'>
): LocalAccess {
  const sandboxOf = threadSandbox(settings, threads);

  return {
    listeningPorts: (threadId) => services.jobs.listeningPorts(threadId),
    isOffline: (threadId) => {
      const { enabled, network } = sandboxOf(threadId);

      return enabled && !network && !services.networkApprovals.isAllowed(threadId);
    },
    rootsOf: async (threadId) => {
      const root = await rootOfThread(threadId);
      if (!root) {
        return [];
      }

      const workspaceId = threads.cached(threadId)?.workspaceId ?? '';

      return [root, ...(await projects.foldersOf(threadId)).folders].filter((folder) => projects.isHere(folder, workspaceId));
    },
    deniedPaths: sandbox.deniedPaths
  };
}
