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
  /** Where the project is cloned from, where its files are not on this machine. */ remoteUrl?: string | null;
  /** Further folders the chats may read and edit, addressed by absolute path. */ extraFolders: string[];
  /** Which mode this project belongs to. */ mode: ThreadMode;
  /** Command prefixes that no longer ask for approval in this project. */ allowedCommands: string[];
  createdAt: number;
}

/** The folders inside one folder of the person's computer, for choosing a project's folder. */
export interface ComputerFolders {
  /** Where the computer keeps projects. */
  root: string;
  path: string;
  /** The folder above, or null at the top. */
  parent: string | null;
  folders: string[];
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

/** A file, in the folders of any project or chat, whose name matches a search. */
export interface FileHit {
  /** As a file tab takes it: relative to the chat's main folder, or absolute in an added folder. */
  path: string;
  name: string;
  /** Where it is inside its folder; empty at the top. */
  directory: string;
  /** The project whose folder holds it; null for the folder of a chat outside any project. */
  projectId: string | null;
  /** That chat; null for a project's folder, which any of its chats can open. */
  threadId: string | null;
}
