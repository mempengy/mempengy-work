import type { Check } from '../checks/detect';
import type { DiagnosticsPlan } from '../diagnostics';
import type { SnapshotStore } from '../snapshots';
// The workspace as the agent loop sees it: four families of operations, whether the folder is on this machine or on a compute runtime.
// The signatures match the classes behind them today, so moving a tool onto this interface changes what it is given and nothing else.
// Arguments and results stay plain data where that costs nothing; the two exceptions (an abort signal, a live process) are noted below.
import type { FilesystemBackend } from 'deepagents';
import type { FileChange, FileNode, GitState, JobInfo } from '@mempengy/shared/ipc';
import type { JobStartOptions } from '../jobs';
import type { ExecRequest, ExecResult, SandboxCallOptions, SandboxSettings } from '../sandbox';
import type { AstQuery, AstSearchResult, FilesQuery, FilesResult, SearchResult, TextQuery } from '../search';

/** Running one command to its end. */
export interface WorkspaceExec {
  /**
   * `request.signal` ends the command when it aborts. It cannot cross a process boundary as data, so a remote workspace turns an abort
   * into a cancel message for the request that is running.
   */
  execute(request: ExecRequest, workspace: string, settings: SandboxSettings, call?: SandboxCallOptions): Promise<ExecResult>;
}

/** Commands that outlive the call that started them. Only what the tools use; the process handle never leaves the machine that owns it. Every call is async, since the jobs may be on another machine. */
export interface WorkspaceJobs {
  start(threadId: string, cwd: string, command: string, options?: { name?: string } & JobStartOptions): Promise<JobInfo>;
  output(jobId: string, from?: number): Promise<{ text: string; next: number; skipped: number }>;
  list(threadId: string): Promise<JobInfo[]>;
  /** A copy of the job as it is now. It does not change afterwards: ask again to see it end. */
  get(jobId: string): Promise<JobInfo | undefined>;
  kill(jobId: string): Promise<void>;
  killThread(threadId: string): Promise<void>;
  finished(threadId: string): Promise<JobInfo[]>;
  markTold(jobIds: string[]): Promise<void>;
  clearFinished(threadId: string): Promise<void>;
  isListenBlocked(jobId: string): Promise<boolean>;
  /** The TCP ports the chat's jobs are listening on. A list, not a `Set`, so it is plain data. */
  listeningPorts(threadId: string): Promise<number[]>;
}

/** Looking through files. Paths are relative to the workspace root and never leave it. */
export interface WorkspaceSearch {
  text(root: string, query: TextQuery): Promise<SearchResult>;
  files(root: string, query: FilesQuery): Promise<FilesResult>;
  /** Structural search. Null when no ast-grep works on the machine. */
  ast(root: string, query: AstQuery): Promise<AstSearchResult | null>;
}

/** Reading and changing files. This is the part of the file backend the file tools use, with the same names. */
export type WorkspaceFiles = Pick<
  FilesystemBackend,
  'ls' | 'read' | 'readRaw' | 'write' | 'delete' | 'edit' | 'grep' | 'glob' | 'uploadFiles' | 'downloadFiles'
> & {
  /**
   * Why an edit of the file would be refused because it changed since this chat last read it, or null when it is fine to edit. The record
   * of what the chat has read lives next to the files, so the check has to run there.
   */
  checkFresh(path: string): Promise<string | null>;
  /** The size of a file, so a tool can turn away one that is too big before reading it. Null when nothing is there; throws for a path outside the folder. */
  stat(path: string): Promise<{ size: number; isDirectory: boolean } | null>;
  /**
   * A version of the file as the chat last saw it, or null when it never read it, the file changed since, or the path is not one it may
   * read. Equal versions mean the same text, so a repeated read can be skipped. `thread` names the chat the record belongs to.
   */
  currentVersion(path: string, thread: string): Promise<string | null>;
};

/** What a file backend is for: the working folder and the project folders added to it, which are mounted at their own absolute paths. */
export interface FilesScope {
  workspace: string;
  folders?: string[];
  /** The added folders are read-only. */
  isReadOnlyFolders?: boolean;
}

export type ScopedTargetKind = 'file' | 'directory';

/** An instruction file found below a folder's root, with the text to show. */
export interface ScopedInstruction {
  root: string;
  directory: string;
  path: string;
  version: string;
  text: string;
  truncated: boolean;
}

/** What the loop needs to know about the folder's contents when it builds a prompt or meets a path: all of it read where the files are. */
/** Records of a folder's state turn by turn, kept so a turn can be shown, compared and reverted. */
export type WorkspaceSnapshots = Pick<SnapshotStore, 'track' | 'diff' | 'readAt' | 'preview' | 'revert' | 'available'>;

/** The first content of each file a chat changed, so the Files tab can show what changed. */
export interface WorkspaceTracker {
  snapshot(threadId: string, root: string, path: string, folders?: string[]): Promise<void>;
  changes(threadId: string, root: string): Promise<FileChange[]>;
  forget(threadId: string): Promise<void>;
}

/** What git says about a folder. */
export interface WorkspaceGit {
  state(root: string): Promise<GitState | null>;
  changes(root: string): Promise<FileChange[]>;
}

/** What the Files tab does with a folder's files: find a path safely, look at it, read it, add to it and remove it. */
export interface WorkspacePanel {
  /** A path from the window, made safe in the folder it names (the main one or an added one). Throws when it leads outside. */
  locate(root: string, folders: string[], path: string): Promise<string>;
  /** What is at a path, or null when nothing is. */
  stat(path: string): Promise<{ isFile: boolean; isDirectory: boolean; size: number; mtimeMs: number } | null>;
  readBytes(path: string): Promise<Uint8Array>;
  /** Writes a file inside the folder, in one step. Null when the path is the folder itself or inside .git. */
  upload(root: string, path: string, bytes: Uint8Array): Promise<{ path: string; size: number } | null>;
  /** Removes a file or folder. False, and nothing is removed, when the path is one of the working folders. */
  remove(path: string, workingFolders: string[]): Promise<boolean>;
}

/** The folder's files as a flat tree for the Files tab. */
export interface WorkspaceTree {
  list(root: string): Promise<FileNode[]>;
  /** The folders inside one folder (those that start with a dot left out), for choosing a project's folder. */
  folders(path: string): Promise<FolderListing>;
}

/** The folders inside a folder of the machine, and the folder above it (null at the top). */
export interface FolderListing {
  path: string;
  parent: string | null;
  folders: string[];
}

export interface FoundChecks {
  /** `configured` when the project lists its own checks, `detected` when they were guessed from its files. */
  source: 'configured' | 'detected';
  checks: Check[];
}

/** What to run after an edit, or why nothing is run. `relativePath` is the file as the folder names it. */
export interface FileDiagnosis {
  relativePath: string;
  plan: DiagnosticsPlan | null;
  /** For a file with no command to run, the problem a built-in syntax check found, if any. */
  syntaxProblem: string | null;
}

export interface WorkspaceContext {
  /** The project's checks (type check, lint, tests) and where the list came from. */
  checks(root: string): Promise<FoundChecks>;
  /** The JDK the project asks for, when one is installed here. */
  javaHome(root: string): Promise<{ home: string; major: number } | null>;
  /** What to run after `path` was edited. Throws when the path is outside the folder. */
  diagnose(root: string, path: string): Promise<FileDiagnosis>;
  /** The path as the folder names it, after links are followed. Throws when it is outside the folder or inside .git. */
  relativePath(root: string, path: string): Promise<string>;
  /** The real path of a folder, after links are followed; the path itself when it cannot be resolved. A model may name a file by it. */
  realPath(path: string): Promise<string>;
  /** A short map of the folder for the system prompt; empty when there is nothing to say. */
  repoMap(root: string): Promise<string>;
  /** The text of the folder's own instructions file (AGENTS.md, or CLAUDE.md when there is none), capped; empty when there is none. */
  projectNotes(root: string): Promise<string>;
  /** The nested instruction files that apply to a path below the root, closest last. */
  scopedInstructions(workspace: string, folders: string[], path: string, kind: ScopedTargetKind): Promise<ScopedInstruction[]>;
}

export interface Workspace {
  readonly context: WorkspaceContext;
  readonly git: WorkspaceGit;
  readonly panel: WorkspacePanel;
  readonly snapshots: WorkspaceSnapshots;
  readonly tracker: WorkspaceTracker;
  readonly tree: WorkspaceTree;
  readonly exec: WorkspaceExec;
  readonly jobs: WorkspaceJobs;
  readonly search: WorkspaceSearch;
  /** The file backend for a scope. The loop adds its own routes (spilled history, skills) on top, and those stay on the loop's machine. */
  files(scope: FilesScope): WorkspaceFiles;
}
