// The chats as data: what each is, and what is done to one.
import type { PermissionMode, ThreadMode } from '@mempengy/shared/events';
import type { SideChatSource, ThreadRow } from '@mempengy/shared/ipc';
import type { Queue } from '@mempengy/shared/queue';
import type { ThreadKind } from '@mempengy/shared/thread-kinds';

/** A chat as it is kept: what a window is shown of it, whose it is, and what a feature made of it. */
export interface ChatRecord extends ThreadRow {
  ownerId: string;
  kind: ThreadKind | null;
}

/** A chat to be made. `workspace` is its folder; a parent it names must be a chat of the caller's. */
export interface NewChat {
  title: string;
  titleSource: 'default' | 'provisional' | 'generated' | 'user';
  workspace: string | null;
  model: string;
  projectId: string | null;
  parentId: string | null;
  workspaceId: string | null;
  mode: ThreadMode;
  permission: PermissionMode | null;
  sandbox: boolean | null;
}

/** What a chat summary carries for cross-chat inspection. */
export interface ChatSummaryRow {
  id: string;
  title: string;
  kind: ThreadKind | null;
  mode: ThreadMode;
  projectId: string | null;
  workspaceId: string | null;
  parentId: string | null;
  updatedAt: number;
}

export interface ChatScopeFilter {
  projectId?: string | null;
  workspaceId?: string | null;
  parentThreadId?: string | null;
  includeInternal?: boolean;
  limit?: number;
}

export interface ContextUsage {
  input: number;
  limit: number;
}

/** A chat changed, in this process or another: what it is now, or null when it is gone. */
export interface ChatChange {
  id: string;
  chat: ChatRecord | null;
}

/** Changes to chats, told as they happen to whoever keeps a copy of what chats are. A subscription, not an operation. */
export interface ChatNotices {
  /** Returns how to stop. */
  subscribe(listener: (change: ChatChange) => void): () => void;
}

/**
 * The chats: what each is, what it is called, how it is set up and what waits in it. What was said in them is `TranscriptData`. A
 * change to what a chat is returns the chat as it is afterwards, or null when the caller has no such chat.
 */
export interface ThreadData {
  get(id: string): Promise<ChatRecord | null>;
  create(chat: NewChat): Promise<ChatRecord>;
  /**
   * Every chat of the caller's, listed or not: what a process that works for one user fills its directory of chats from. One that
   * serves them all fills it from the control plane.
   */
  directory(): Promise<ChatRecord[]>;
  /** The chats shown in the chat list, the latest first. */
  list(): Promise<ChatRecord[]>;
  page(offset: number, size: number): Promise<{ rows: ChatRecord[]; more: boolean }>;
  /** Titles match a prefix of every word. */
  searchTitles(query: string, mode: ThreadMode): Promise<ChatRecord[]>;
  summary(id: string): Promise<ChatSummaryRow | null>;
  listScoped(filter: ChatScopeFilter): Promise<ChatSummaryRow[]>;
  sideChats(parentId: string): Promise<{ thread: ChatRecord; source: SideChatSource }[]>;
  /** Chats a feature ran for a chat that is gone. A fork also has a missing parent, but is a chat of its own. */
  orphanedAgentChats(): Promise<string[]>;
  /** What a chat remembers beside its transcript: messages waiting to be sent, and the last context usage. */
  meta(threadId: string): Promise<{ queue?: Queue; usage?: ContextUsage }>;
  /** An empty queue is not stored. */
  setQueue(threadId: string, queue: Queue): Promise<void>;
  setUsage(threadId: string, usage: ContextUsage | null): Promise<void>;
  /** The chat whose documents, folder and project this one works in. */
  resourceThreadId(threadId: string): Promise<string>;
  /** The sandbox choice that applies to a chat: its own, else that of the chat it works for. Null when none of them chose. */
  sandboxChoice(id: string): Promise<boolean | null>;
  /** The chat and every chat whose sandbox follows its choice. */
  sandboxFollowers(id: string): Promise<string[]>;
  hasMode(id: string, feature: string): Promise<boolean>;
  /** Into a project, taking its workspace, or out of any. */
  move(id: string, projectId: string | null): Promise<ChatRecord | null>;
  moveWorkspace(id: string, workspaceId: string | null): Promise<ChatRecord | null>;
  setPlan(id: string, isOn: boolean): Promise<ChatRecord | null>;
  setMode(id: string, feature: string, isOn: boolean): Promise<ChatRecord | null>;
  setPermission(id: string, permission: PermissionMode): Promise<ChatRecord | null>;
  setSandbox(id: string, isEnabled: boolean): Promise<ChatRecord | null>;
  setModel(id: string, model: string): Promise<ChatRecord | null>;
  setKind(id: string, kind: ThreadKind): Promise<ChatRecord | null>;
  /** Whether a generated title may still replace this one: nobody chose it, and none was written yet. */
  canRetitle(id: string): Promise<boolean>;
  /** Null when the title was not replaced. */
  setGeneratedTitle(id: string, title: string): Promise<ChatRecord | null>;
  /** The user names the chat: no generated title replaces it from now on. */
  rename(id: string, title: string): Promise<ChatRecord | null>;
  /**
   * A new chat set up like `sourceId`, with what `fork` says brought along, all at once: the whole fork is there, or none of it.
   * The files of the folders and what features keep are not the data's to copy.
   */
  fork(sourceId: string, fork: ChatFork): Promise<ForkedChat>;
  /**
   * Back to just before an item, all at once: the items from it on are removed, the saved state is cut back, and what waited in the
   * chat is dropped. The chat moves up the list.
   */
  rewind(id: string, cut: ChatCut): Promise<ChatRecord | null>;
  /** Its transcript, saved state, documents and other records go with it, all at once. */
  delete(id: string): Promise<void>;
}

export interface ChatFork {
  title: string;
  titleSource: NewChat['titleSource'];
  /** The chat the new one belongs to. */
  parentId: string | null;
  /** The transcript to bring: all of it, or what came before an item. Left out, the new chat starts with nothing said in it. */
  items?: { beforeItemId?: number };
  /** The saved state to bring: all of it when left out, none for null, else up to that checkpoint. */
  upToCheckpointId?: string | null;
  /** Bring the chat's documents, with their versions and comments. */
  hasDocuments?: boolean;
  /** Makes the new chat a side chat of where it was started from. */
  sideSource?: SideChatSource;
}

export interface ForkedChat {
  chat: ChatRecord;
  /** Each copied document's and comment's old ID with its new one. */
  documents: [number, number][];
  comments: [number, number][];
}

export interface ChatCut {
  itemId: number;
  /** The checkpoint the saved state goes back to, or null for none. */
  upToCheckpointId: string | null;
}
