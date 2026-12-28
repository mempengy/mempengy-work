// The workspace of the machine the loop runs on: the sandbox, the job manager, the search service and the file backend, as they are today.
import { realpath } from 'node:fs/promises';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { inWorkspace as inFolder } from '../agent/folder-paths';
import { rootFor } from '../agent/roots';
import { GuardedFilesystemBackend } from '../agent/guarded-backend';
import { ProjectBackend } from '../agent/project-backend';
import type { JobManager } from '../jobs';
import type { SandboxManager } from '../sandbox';
import type { SearchService } from '../search';
import { inWorkspace, relativeTo } from '../agent/workspace-path';
import { checkDetectionSource, detectChecks } from '../checks/detect';
import { javaHomeFor } from '../checks/java';
import { diagnosticsPlan, jsonSyntaxCheck } from '../diagnostics/plan';
import { ChangeTracker, listTree } from '../change-tracker';
import { gitChanges, gitState } from '../git-state';
import type { SnapshotStore } from '../snapshots';
import { readProject } from '../instructions';
import { repoMap } from '../repo-map';
import { resolveScopedInstructions } from './scoped-lookup';
import type { FilesScope, FolderListing, Workspace, WorkspaceContext, WorkspacePanel, WorkspaceFiles, WorkspaceSearch } from './types';

export interface LocalWorkspaceParts {
  sandbox: SandboxManager;
  jobs: JobManager;
  search: SearchService;
  snapshots: SnapshotStore;
  /** Remembers what the agent changed. A new one when not given. */
  tracker?: ChangeTracker;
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

/** The Files tab's work on a folder on this machine. */
export const localPanel: WorkspacePanel = {
  locate: async (root, folders, path) => {
    const at = rootFor(root, folders, path);

    return inFolder(at.root, at.path);
  },
  stat: async (path) => {
    try {
      const found = statSync(path);

      return { isFile: found.isFile(), isDirectory: found.isDirectory(), size: found.size, mtimeMs: found.mtimeMs };
    } catch {
      return null;
    }
  },
  readBytes: async (path) => new Uint8Array(readFileSync(path)),
  upload: async (root, path, bytes) => {
    const realRoot = inFolder(root, '.');
    const absolute = inFolder(root, path);
    const shown = relative(realRoot, absolute);
    if (!shown || shown === '.' || shown.split(sep).includes('.git')) {
      return null;
    }

    mkdirSync(dirname(absolute), { recursive: true });
    const temporary = `${absolute}.upload.${Date.now()}.tmp`;
    writeFileSync(temporary, bytes);
    renameSync(temporary, absolute);

    return { path: shown.split(sep).join('/'), size: bytes.byteLength };
  },
  remove: async (path, workingFolders) => {
    // Links in the folder are followed when the path is made safe, so the folder is compared the same way.
    if (workingFolders.some((dir) => path === dir || path === inFolder(dir, '.'))) {
      return false;
    }

    rmSync(path, { recursive: true, force: true });

    return true;
  }
};

/** What the folders on this machine say about themselves. */
export const localContext: WorkspaceContext = {
  checks: async (root) => ({ source: checkDetectionSource(root), checks: detectChecks(root) }),
  javaHome: async (root) => javaHomeFor(root),
  diagnose: async (root, path) => {
    const absolute = inWorkspace(root, path);
    const relativePath = relativeTo(root, absolute);
    const plan = diagnosticsPlan(root, relativePath);

    return { relativePath, plan, syntaxProblem: plan ? null : jsonSyntaxCheck(absolute, relativePath) };
  },
  relativePath: async (root, path) => relativeTo(root, inWorkspace(root, path)),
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

/** The folders directly inside `path`, sorted; a folder that cannot be read lists as empty. */
export function listFolders(path: string): FolderListing {
  const resolved = resolve(path);
  let folders: string[] = [];
  try {
    folders = readdirSync(resolved, { withFileTypes: true })
      .filter((entry) => !entry.name.startsWith('.') && (entry.isDirectory() || (entry.isSymbolicLink() && isFolderLink(join(resolved, entry.name)))))
      .map((entry) => entry.name)
      .sort((first, second) => first.localeCompare(second));
  } catch {
    // Not readable: nothing to list.
  }

  const parent = dirname(resolved);

  return { path: resolved, parent: parent === resolved ? null : parent, folders };
}

const isFolderLink = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

export function createLocalWorkspace({ sandbox, jobs, search, snapshots, tracker = new ChangeTracker() }: LocalWorkspaceParts): Workspace {
  return {
    context: localContext,
    panel: localPanel,
    git: { state: (root) => gitState(root), changes: (root) => gitChanges(root) },
    snapshots,
    tracker: {
      snapshot: async (threadId, root, path, folders) => tracker.snapshot(threadId, root, path, folders),
      changes: async (threadId, root) => tracker.changes(threadId, root),
      forget: async (threadId) => tracker.forget(threadId)
    },
    tree: { list: async (root) => listTree(root), folders: async (path) => listFolders(path) },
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
