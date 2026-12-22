import type { ThreadMode } from '../events';

export interface FileNode {
  path: string;
  name: string;
  dir: boolean;
  depth: number;
  /** A project folder heading a group, when the project has more than one. */ folder?: 'main' | 'added' | 'missing';
}

/** Where a project's git repository stands: the branch and how much is uncommitted. `null` for a folder that is not a repository. */
export interface GitState {
  /** The folder is a linked worktree (a worker's), not the main checkout. */ worktree: boolean;
  branch: string | null;
  detached: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  staged: number;
  unstaged: number;
  untracked: number;
}

export interface FileChange {
  path: string;
  status: 'A' | 'M' | 'D';
  before: string;
  after: string;
}

/** Workspaces group projects; a project groups chats and gives them shared instructions and a place for files. */
export interface WorkspaceInfo {
  id: string;
  name: string;
  createdAt: number;
}

export interface ProjectInfo {
  id: string;
  workspaceId: string;
  name: string;
  instructions: string;
  /** The main linked folder on disk. Without one, files live in app storage. */ folderPath: string | null;
  /** Further folders the chats may read and edit, addressed by absolute path. */ extraFolders: string[];
  /** Which mode this project belongs to. */ mode: ThreadMode;
  /** Command prefixes that no longer ask for approval in this project. */ allowedCommands: string[];
  createdAt: number;
}

export interface WorkspaceTree {
  workspaces: WorkspaceInfo[];
  projects: ProjectInfo[];
}

export interface ProjectPatch {
  allowedCommands?: string[];
  name?: string;
  instructions?: string;
  folderPath?: string | null;
  extraFolders?: string[];
  workspaceId?: string;
}
