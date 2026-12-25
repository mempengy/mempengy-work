import type { AgentEvent, PermissionMode, ThreadMode } from '../events';
import type { Attachment } from '../attachments';
import type { AvatarLook } from '../../themes/avatar-ids';

/** What the settings page sends for an expert. */
export type HatInput = {
  id?: string;
  name: string;
  initials?: string;
  color: number;
  short: string;
  prompt: string;
  avatar?: AvatarLook | null;
  model?: string | null;
};

export interface ThreadRow {
  id: string;
  title: string;
  workspace: string | null;
  /** The workspace this chat lives in (for chats outside any project). */
  workspaceId: string | null;
  /** The project this chat belongs to, if any. */
  projectId: string | null;
  /** The thread this conversation was forked from, if any. */
  parentId?: string | null;
  model: string;
  /** What the chat is for; chats made before modes existed are `work`. */
  mode: ThreadMode;
  /** Plan mode is on: nothing can be changed until the user approves the agent's plan. */
  plan: boolean;
  /** The modes that features have switched on for the chat, by feature id: "huddle" has the agent start a huddle for the request. */
  modes: string[];
  /** What the agent may do without asking in this chat; null follows the default in settings. */
  permission: PermissionMode | null;
  /** Whether this chat's commands run in the sandbox; null follows its parent chat, else the setting. */
  sandbox: boolean | null;
  updatedAt: number;
}

/** Where a chat works and how its commands are confined. */
export interface ThreadEnvironment {
  /** Null when the chat has no folder, or it is gone. */
  folder: string | null;
  /** The sandbox choice that applies, inherited or its own; null follows the setting. */
  sandbox: boolean | null;
  /** The chat, or one that follows its choice, is running or waiting for approval. */
  isSandboxLocked: boolean;
}

/** An application that can open a folder. */
export interface FolderApp {
  id: string;
  label: string;
}

/** What can be done with a chat's folder. */
export interface FolderDetails {
  /** The web page of the folder's git remote. */
  repositoryUrl: string | null;
  apps: FolderApp[];
}

export interface SideChatSource {
  type: 'chat' | 'doc' | 'general';
  label: string;
  quote: string;
}

/** A chat whose messages match a search. The snippet wraps matched words in HIT_START / HIT_END. */
export interface ContentHit {
  threadId: string;
  snippet: string;
}

export interface SideChatInfo {
  thread: ThreadRow;
  source: SideChatSource;
}

/** `quiet`: a message the user sent to experts of a huddle. It is in the chat, but no run of this chat follows it. */
export type ThreadItem =
  { kind: 'user'; text: string; attachments?: Attachment[]; quiet?: boolean; replyTo?: string; at: number } | { kind: 'event'; event: AgentEvent; at: number };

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

/** What rewinding with files would do: each file as it would end up (A comes back, D is deleted, M is overwritten). `recorded` is false for a message sent before file changes were kept. */
export interface RewindPreview {
  recorded: boolean;
  files: { path: string; status: 'A' | 'M' | 'D' }[];
  /** Added folders that are gone, so their files stay as they are. */ skipped?: string[];
}

/** A shell command the agent started in the background. Output stays in main; the interface fetches it by offset. */
export interface JobInfo {
  id: string;
  threadId: string;
  command: string;
  name: string;
  status: 'running' | 'exited' | 'killed' | 'failed';
  exitCode: number | null;
  startedAt: number;
  endedAt: number | null;
  bytes: number;
  sandboxed?: boolean;
  /** A port the job printed that it is listening on (a dev server), once seen. */ port?: number;
  /** The latest line it printed, without color codes. */ lastLine?: string;
  /** The first line that reads as an error. */ errorLine?: string;
  lastOutputAt?: number;
  /** The user removed it from their list. The agent can still read it. */ isCleared?: boolean;
}

export type JobEvent = { type: 'started' | 'changed'; job: JobInfo };
