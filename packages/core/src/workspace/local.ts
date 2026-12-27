// The workspace of the machine the loop runs on: the sandbox, the job manager, the search service and the file backend, as they are today.
import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { GuardedFilesystemBackend } from '../agent/guarded-backend';
import { ProjectBackend } from '../agent/project-backend';
import type { JobManager } from '../jobs';
import type { SandboxManager } from '../sandbox';
import type { SearchService } from '../search';
import { readProject } from '../instructions';
import { repoMap } from '../repo-map';
import { resolveScopedInstructions } from './scoped-lookup';
import type { FilesScope, Workspace, WorkspaceContext, WorkspaceFiles, WorkspaceSearch } from './types';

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

/** What the folders on this machine say about themselves. */
export const localContext: WorkspaceContext = {
  realPath: async (path) => {
    try {
      return await realpath(path);
    } catch {
      return resolve(path);
    }
  },
  repoMap: (root) => repoMap(root),
  projectNotes: async (root) => readProject(root)?.content ?? '',
  scopedInstructions: async (workspace, folders, path, kind) => resolveScopedInstructions(workspace, folders, path, kind)
};

/** Search over this machine's files, by whichever backend the service found works. */
export function localSearch(search: SearchService): WorkspaceSearch {
  return {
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
  };
}

export function createLocalWorkspace({ sandbox, jobs, search }: LocalWorkspaceParts): Workspace {
  return {
    context: localContext,
    exec: {
      execute: (request, workspace, settings, call) => sandbox.execute(request, workspace, settings, call)
    },
    jobs: {
      start: async (threadId, cwd, command, options) => structuredClone(jobs.start(threadId, cwd, command, options)),
      output: async (jobId, from) => jobs.output(jobId, from),
      list: async (threadId) => structuredClone(jobs.list(threadId)),
      get: async (jobId) => structuredClone(jobs.get(jobId)),
      kill: async (jobId) => jobs.kill(jobId),
      killThread: async (threadId) => jobs.killThread(threadId),
      finished: async (threadId) => structuredClone(jobs.finished(threadId)),
      markTold: async (jobIds) => jobs.markTold(jobIds),
      clearFinished: async (threadId) => jobs.clearFinished(threadId),
      isListenBlocked: async (jobId) => jobs.isListenBlocked(jobId),
      listeningPorts: async (threadId) => [...(await jobs.listeningPorts(threadId))]
    },
    search: localSearch(search),
    files: filesFor
  };
}
