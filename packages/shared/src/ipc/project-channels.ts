import type { ThreadMode } from '../events';
import type { FileChange, FileHit, FileNode, GitState, ProjectPatch, WorkspaceTree } from './projects';
import type { PublicSettings } from './settings';

/** Projects, workspaces and the files in them. */
export interface ProjectIpc {
  'workspace:pick': () => PublicSettings;
  'workspace:set': (path: string) => PublicSettings;
  'files:tree': (threadId?: string) => FileNode[];
  /** A file in the workspace, for previewing. Refuses anything outside it or over 30 MB. */
  'files:read': (path: string, threadId?: string) => { name: string; size: number; mtime: number; bytes: Uint8Array };
  /** Upload a file into the workspace (up to 30 MB). Refuses paths outside the workspace or inside `.git`. */
  'files:upload': (path: string, bytes: Uint8Array, threadId?: string) => { path: string; size: number };
  'files:open': (path: string, threadId?: string) => void;
  'files:reveal': (path: string, threadId?: string) => void;
  /** Permanently delete a file or folder inside the workspace. Refuses workspace roots and paths outside them. */
  'files:delete': (path: string, threadId?: string) => void;
  'files:changes': (threadId: string) => FileChange[];
  'git:state': (threadId: string) => GitState | null;
  /** Every uncommitted change in the chat's project folder against HEAD, as text diffs (binary and very large files are left out). */
  'git:changes': (threadId: string) => FileChange[];
  /** One file of a turn's changes, from its two snapshots. */
  'files:turnChange': (threadId: string, start: string, end: string, path: string) => FileChange | null;
  /** Files of any folder of the mode, by name; those of the open chat come first. */
  'files:search': (query: string, mode: ThreadMode, currentThreadId: string | null) => FileHit[];
  'workspaces:list': () => WorkspaceTree;
  'workspaces:create': (name: string) => WorkspaceTree & { createdId: string };
  'workspaces:rename': (id: string, name: string) => WorkspaceTree;
  'workspaces:delete': (id: string) => WorkspaceTree;
  /** The project's folders that cannot be found on disk right now. */
  'projects:missingFolders': (id: string) => string[];
  // oxlint-disable-next-line max-params -- IPC contract shared with the main process
  'projects:create': (
    workspaceId: string,
    name: string,
    instructions?: string,
    folderPath?: string | null,
    mode?: ThreadMode,
    extraFolders?: string[]
  ) => WorkspaceTree & { createdId: string };
  'projects:update': (id: string, patch: ProjectPatch) => WorkspaceTree;
  'projects:delete': (id: string) => WorkspaceTree;
  /** Ask for a folder to link to a project. Null if the user cancels. */
  'projects:pickFolder': () => string | null;
  /** The project on screen. Its folder (if any) is what Skills and project instructions in Settings refer to. */
  'projects:activate': (id: string | null) => PublicSettings;
}
