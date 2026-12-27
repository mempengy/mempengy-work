// Every operation a workspace offers, named once, with what kind of operation it is. A remote workspace and the dispatcher on the
// compute side are both generated from this table, so a tool author never writes dispatch, retries or fencing. The type below fails
// the build when an operation is added to a family without an entry here, or an entry is left behind after one is removed.
import type { WorkspaceContext, WorkspaceExec, WorkspaceFiles, WorkspaceJobs, WorkspaceSearch } from './types';

/**
 * - `read`: changes nothing, so a lost answer may be asked for again.
 * - `write`: changes the workspace, so it is sent at most once and never retried after the request left.
 * - `job`: runs for a while and may outlive the connection; it is cancelled, not retried.
 * - `stream`: answers in pieces (reserved for output that is read as it arrives).
 */
export type OperationKind = 'read' | 'write' | 'job' | 'stream';

interface Families {
  context: WorkspaceContext;
  exec: WorkspaceExec;
  files: WorkspaceFiles;
  jobs: WorkspaceJobs;
  search: WorkspaceSearch;
}

export type OperationName = { [Family in keyof Families]: `${Family}.${Extract<keyof Families[Family], string>}` }[keyof Families];

export const OPERATION_KINDS: Record<OperationName, OperationKind> = {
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
