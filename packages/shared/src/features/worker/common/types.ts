export type WorkerStatus = 'running' | 'done' | 'failed' | 'stopped' | 'interrupted' | 'merged' | 'discarded';

/** A background worker started from a code chat: its own chat, in its own git worktree and branch. */
export interface WorkerInfo {
  threadId: string;
  name: string;
  branch: string;
  status: WorkerStatus;
  summary: string;
  createdAt: number;
  /** The worker has stopped to ask for an approval or an answer, and waits for the user to open its chat. */
  waiting: boolean;
}
