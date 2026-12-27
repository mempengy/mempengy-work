import type { StorageUsage } from '../storage-limits';

/** An export or import under way, finished or failed. Progress is pushed on `data:progress` a few times a second. */
export interface DataProgress {
  op: 'export' | 'import';
  stage: 'running' | 'finishing' | 'done' | 'error' | 'cancelled';
  /** What is being worked on: "Chats", "Documents", "Attachments", "Workspace files". */
  phase?: string;
  done?: number;
  total?: number;
  bytes: number;
  totalBytes: number;
  /** An error, or the summary of an import. */
  message?: string;
  /** Where a finished export was saved. */
  path?: string;
}

export interface ImportPreview {
  fileName: string;
  exportedAt: number;
  appVersion: string;
  counts: { chats: number; projects: number; artifacts: number; attachments: number; workspaceFiles: number };
  existingChats: number;
  bytes: number;
}

export interface DataUsage {
  history: number;
  workspaces: number;
  chats: number;
  /** What the user has stored on a server that limits it. Left out where nothing is limited. */
  storage?: StorageUsage;
}
