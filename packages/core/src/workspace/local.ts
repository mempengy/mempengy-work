// The workspace of the machine the loop runs on: the sandbox, the job manager, the search service and the file backend, as they are today.
import { GuardedFilesystemBackend } from '../agent/guarded-backend';
import { ProjectBackend } from '../agent/project-backend';
import type { JobManager } from '../jobs';
import type { SandboxManager } from '../sandbox';
import type { SearchService } from '../search';
import type { FilesScope, Workspace, WorkspaceFiles } from './types';

export interface LocalWorkspaceParts {
  sandbox: SandboxManager;
  jobs: JobManager;
  search: SearchService;
}

/** The file backend for a scope: the working folder, with each added folder mounted at its own absolute path. */
export function filesFor(scope: FilesScope): WorkspaceFiles {
  const workspace = new GuardedFilesystemBackend({ rootDir: scope.workspace, virtualMode: true });
  if (!scope.folders?.length) {
    return workspace;
  }

  const routes: Record<string, GuardedFilesystemBackend> = {};
  for (const folder of scope.folders) {
    routes[`${folder}/`] = new GuardedFilesystemBackend({ rootDir: folder, virtualMode: true, readOnly: scope.isReadOnlyFolders });
  }

  return new ProjectBackend(workspace, routes);
}

export function createLocalWorkspace({ sandbox, jobs, search }: LocalWorkspaceParts): Workspace {
  return {
    exec: {
      execute: (request, workspace, settings, call) => sandbox.execute(request, workspace, settings, call)
    },
    jobs: {
      start: (threadId, cwd, command, options) => jobs.start(threadId, cwd, command, options),
      output: (jobId, from) => jobs.output(jobId, from),
      list: (threadId) => jobs.list(threadId),
      get: (jobId) => jobs.get(jobId),
      kill: (jobId) => jobs.kill(jobId),
      killThread: (threadId) => jobs.killThread(threadId),
      finished: (threadId) => jobs.finished(threadId),
      markTold: (jobIds) => jobs.markTold(jobIds),
      clearFinished: (threadId) => jobs.clearFinished(threadId),
      isListenBlocked: (jobId) => jobs.isListenBlocked(jobId),
      listeningPorts: async (threadId) => [...(await jobs.listeningPorts(threadId))]
    },
    search: {
      text: async (root, query) => {
        const backend = await search.backend();

        return backend.text(root, query);
      },
      files: async (root, query) => {
        const backend = await search.backend();

        return backend.files(root, query);
      },
      ast: async (root, query) => {
        const backend = await search.astGrep();

        return backend ? backend.search(root, query) : null;
      }
    },
    files: filesFor
  };
}
