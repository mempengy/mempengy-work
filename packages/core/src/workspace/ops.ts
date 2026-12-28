// Every operation a workspace offers, named once, with what kind of operation it is. A remote workspace and the dispatcher on the
// compute side are both generated from this table, so a tool author never writes dispatch, retries or fencing. The type below fails
// the build when an operation is added to a family without an entry here, or an entry is left behind after one is removed.
import type {
  WorkspaceGit,
  WorkspacePanel,
  WorkspaceSnapshots,
  WorkspaceTracker,
  WorkspaceTree,
  WorkspaceContext,
  WorkspaceExec,
  WorkspaceFiles,
  WorkspaceJobs,
  WorkspaceSearch
} from './types';

/**
 * - `read`: changes nothing, so a lost answer may be asked for again.
 * - `write`: changes the workspace, so it is sent at most once and never retried after the request left.
 * - `job`: runs for a while and may outlive the connection; it is cancelled, not retried.
 * - `stream`: answers in pieces (reserved for output that is read as it arrives).
 */
export type OperationKind = 'read' | 'write' | 'job' | 'stream';

interface Families {
  context: WorkspaceContext;
  git: WorkspaceGit;
  panel: WorkspacePanel;
  snapshots: WorkspaceSnapshots;
  tracker: WorkspaceTracker;
  tree: WorkspaceTree;
  exec: WorkspaceExec;
  files: WorkspaceFiles;
  jobs: WorkspaceJobs;
  search: WorkspaceSearch;
}

export type OperationName = { [Family in keyof Families]: `${Family}.${Extract<keyof Families[Family], string>}` }[keyof Families];

export const OPERATION_KINDS: Record<OperationName, OperationKind> = {
  // Taking a snapshot of the folder as it is now is safe to repeat: the same state gives the same tree.
  'snapshots.track': 'read',
  'snapshots.diff': 'read',
  'snapshots.readAt': 'read',
  'snapshots.preview': 'read',
  'snapshots.available': 'read',
  'snapshots.revert': 'write',
  // Only the first snapshot of a file counts, so repeating it changes nothing.
  'tracker.snapshot': 'read',
  'tracker.changes': 'read',
  'tracker.forget': 'read',
  'panel.locate': 'read',
  'panel.stat': 'read',
  'panel.readBytes': 'read',
  'panel.upload': 'write',
  'panel.remove': 'write',
  'git.state': 'read',
  'git.changes': 'read',
  'tree.list': 'read',
  'tree.folders': 'read',

  'context.checks': 'read',
  'context.javaHome': 'read',
  'context.diagnose': 'read',
  'context.relativePath': 'read',
  'context.realPath': 'read',
  'context.repoMap': 'read',
  'context.projectNotes': 'read',
  'context.scopedInstructions': 'read',

  'exec.execute': 'job',

  'files.ls': 'read',
  'files.read': 'read',
  'files.readRaw': 'read',
  'files.grep': 'read',
  'files.glob': 'read',
  'files.downloadFiles': 'read',
  'files.checkFresh': 'read',
  'files.stat': 'read',
  'files.currentVersion': 'read',
  'files.write': 'write',
  'files.edit': 'write',
  'files.delete': 'write',
  'files.uploadFiles': 'write',

  'jobs.start': 'job',
  'jobs.output': 'read',
  'jobs.list': 'read',
  'jobs.get': 'read',
  'jobs.finished': 'read',
  'jobs.isListenBlocked': 'read',
  'jobs.listeningPorts': 'read',
  'jobs.kill': 'write',
  'jobs.killThread': 'write',
  'jobs.markTold': 'write',
  'jobs.clearFinished': 'write',

  'search.text': 'read',
  'search.files': 'read',
  'search.ast': 'read'
};

export const operationNames = (): OperationName[] => Object.keys(OPERATION_KINDS) as OperationName[];

export const kindOfOperation = (name: OperationName): OperationKind => OPERATION_KINDS[name];

/** Only a read may be sent again after an answer was lost. */
export const isRetryable = (kind: OperationKind): boolean => kind === 'read';

/** Splits `files.read` into its family and method. */
export function splitOperation(name: OperationName): { family: keyof Families; method: string } {
  const dot = name.indexOf('.');

  return { family: name.slice(0, dot) as keyof Families, method: name.slice(dot + 1) };
}
