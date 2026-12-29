// What the agent loop and the features keep, as operations. Every method is asynchronous and takes and gives plain values (JSON and
// bytes), so the data can be in this process or across a network. None takes an owner: it is the context's.
import type { CheckpointData } from './checkpoint-types';
import type { ArtifactData, AttachmentData } from './artifact-types';
import type { Actor } from '@mempengy/shared/actor';
import type { Attachment } from '@mempengy/shared/attachments';
import type { PermissionMode, ThreadMode } from '@mempengy/shared/events';
import type {
  Comment,
  ContentHit,
  FileAnchor,
  ProjectInfo,
  SideChatSource,
  ThreadItem,
  ThreadRow,
  TokenTotals,
  UsageReport,
  WorkspaceInfo,
  WorkspaceTree
} from '@mempengy/shared/ipc';
import type { Queue } from '@mempengy/shared/queue';
import type { ThreadKind } from '@mempengy/shared/thread-kinds';
import type { TurnRecord } from '../snapshots';
import type { QuoteAnchor } from '@mempengy/shared/quote-anchor';
import type { Part } from '../agent/tools/claim-rules';

/** The tokens of one model call. Counts only: never what was said. */
export interface UsageCall {
  threadId: string | null;
  provider: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reported: boolean;
}

export type ModelTokens = TokenTotals & { provider: string; model: string };

export interface UsageData {
  record(call: UsageCall, at?: number): Promise<void>;
  /** What these chats have used of a budget since a time, with tokens read from a cache counted at about what they cost. */
  spentBy(threadIds: string[], since: number): Promise<number>;
  /** One chat's tokens by model, the largest first. */
  byModel(threadId: string): Promise<ModelTokens[]>;
  /** The last `days` calendar days up to `now`, as the days fall in `timeZone` (an IANA name): that of the person who is looking. */
  daily(days: number, range: { timeZone: string; now?: number }): Promise<UsageReport>;
}

export interface ClaimRow {
  artifactId: number;
  part: string;
  /** The document block the lock is on; `NO_BLOCK` for a part that is not one. */
  blockId: string;
  actor: Actor;
  expiresAt: number;
}

/** A place in the line for a part that another holds. */
export type Wait = Part & { artifactId: number; actor: Actor };

/** One who reached the head of a line: the part is theirs now, or `isGone` and there is no such part any more. */
export interface Grant {
  wait: Wait;
  isGone: boolean;
}

export interface ClaimRequest {
  artifactId: number;
  part: string;
  blockId: string;
  actor: Actor;
  ttlMs: number;
}

export type ClaimOutcome = { isTaken: true; claim: ClaimRow } | { isTaken: false; heldBy: ClaimRow };

export interface ReleaseRequest {
  artifactId: number;
  part: string;
  actor: Actor;
  /** One block of that name; every one when left out. */
  blockId?: string;
}

/**
 * The claims on parts of artifacts and the lines waiting for them. A claim expires unless its holder is one of `keptActors`: whoever
 * waits for an answer keeps what it holds, and only the caller knows who that is. Whatever frees a part also serves the line, in the
 * same step, and says who was served.
 */
export interface ClaimData {
  /** Every claim on an artifact, expired ones too. */
  list(artifactId: number): Promise<ClaimRow[]>;
  /** Everyone with a claim that has run out, or will within `withinMs`: those the caller has to say whether it keeps. */
  lapsingHolders(withinMs: number): Promise<Actor[]>;
  /** Gives the actor's claims their full time again, on one artifact or all, and returns the claims on that artifact. */
  renew(actor: Actor, artifactId?: number): Promise<ClaimRow[]>;
  /** Takes the part for the actor, or renews it, unless another holds it. Claims that have run out are dropped first. */
  claim(request: ClaimRequest, keptActors: Actor[]): Promise<ClaimOutcome>;
  release(request: ReleaseRequest, keptActors: Actor[]): Promise<Grant[]>;
  releaseAll(actor: Actor, keptActors: Actor[]): Promise<Grant[]>;
  releaseIn(artifactIds: number[], actor: Actor, keptActors: Actor[]): Promise<Grant[]>;
  /**
   * Keeps a document's locks with their blocks, which are stored already: a lock whose block is gone goes too, and one whose block
   * was renamed is called by the new name. Says whether what any claim is called changed.
   */
  follow(artifactId: number, keptActors: Actor[]): Promise<{ isChanged: boolean; grants: Grant[] }>;
  /** Puts the actor in line, unless the holder is waiting, directly or through others, for something the actor holds. */
  joinLine(wait: Wait, holder: Actor, keptActors: Actor[]): Promise<'joined' | 'wouldDeadlock'>;
  /** Takes the actor out of line: for one part, or for everything. Whether it was in line. */
  leaveLine(actor: Actor, artifactId?: number | null, part?: string): Promise<boolean>;
  waitsOf(actor: Actor): Promise<Wait[]>;
  /** Those this actor waits for. */
  holdersAhead(actor: Actor, keptActors: Actor[]): Promise<Actor[]>;
}

export interface NewComment {
  quote: string;
  body: string;
  author: Actor;
  anchor?: QuoteAnchor;
  pin?: FileAnchor;
}

/** Comment threads on a document. Anchored by the quoted text, not by position, so they survive edits and markdown round trips. */
export interface CommentData {
  /** Comments of one document, or of the whole chat when docId is omitted. */
  list(threadId: string, docId?: number): Promise<Comment[]>;
  /** A quote that came without an anchor is found in the document; words that stand in several places are refused. */
  add(threadId: string, docId: number, comment: NewComment): Promise<Comment>;
  /**
   * Keeps a comment's anchor in step with the text around its quote, as the screen last saw it. Ignored when the comment has since
   * been moved to other words, which that anchor says nothing about.
   */
  setAnchor(threadId: string, id: number, anchor: QuoteAnchor, quote: string): Promise<void>;
  /** Puts a file comment where its pin now points, and names the place as it is called now. */
  setPin(threadId: string, id: number, pin: FileAnchor, quote?: string): Promise<void>;
  reply(threadId: string, parentId: number, body: string, author: Actor): Promise<Comment>;
  /** Puts a thread on new wording, for when its passage has been rewritten: otherwise it would have no place left to show. */
  move(threadId: string, id: number, quote: string): Promise<void>;
  /** An agent resolves only what an agent raised: whether the user's own comment is dealt with is for the user to say. */
  resolveByAgent(threadId: string, id: number): Promise<void>;
  resolve(threadId: string, id: number, isResolved: boolean): Promise<void>;
  /** Deleting a thread's first comment removes the whole thread. */
  delete(threadId: string, id: number): Promise<void>;
  /** Copies every thread to another chat, onto the documents that `documents` pairs each old one with. Returns old and new IDs. */
  copyThread(fromThreadId: string, toThreadId: string, documents: [number, number][]): Promise<[number, number][]>;
}

/** What is kept of a message the user sent. */
export interface SavedUserMessage {
  text: string;
  attachments?: Attachment[];
  checkpointId?: string | null;
  quiet?: boolean;
  replyTo?: string;
  focusHatId?: string;
  /** What the folder looked like around the turn this message started. */
  turn?: Partial<TurnRecord>;
}

/**
 * One item of a transcript as it is saved: a `SavedUserMessage` or an agent event, as JSON. What it does to its chat is saved with it,
 * so neither can happen without the other.
 */
export interface NewTranscriptItem {
  kind: 'user' | 'event';
  json: string;
  at: number;
  /** Something happened in the chat: it moves up the list. */
  isActivity?: boolean;
  /** A name for the chat until a better one is written. Taken only while the chat still has the one it was made with. */
  provisionalTitle?: string;
}

export interface ScopedContentHit extends ContentHit {
  title: string;
  kind: ThreadKind | null;
  mode: ThreadMode;
  updatedAt: number;
}

export interface TranscriptSearch {
  projectId?: string | null;
  workspaceId?: string | null;
  parentThreadId?: string | null;
  threadId?: string | null;
  includeInternal?: boolean;
  limit?: number;
}

export interface TranscriptData {
  /** Saves one item at the end of a chat and returns its ID. Refused when the caller's run lost the chat. */
  append(threadId: string, item: NewTranscriptItem): Promise<number>;
  /** Adds what the folders looked like to what a user message already holds about its turn. */
  setTurnTrees(itemId: number, trees: Partial<TurnRecord>): Promise<void>;
  turnOf(itemId: number): Promise<TurnRecord | null>;
  latestUserItem(threadId: string): Promise<number | null>;
  turnsFrom(threadId: string, userIndex: number): Promise<(TurnRecord & { id: number })[]>;
  trailingCompactionCut(threadId: string): Promise<{ beforeItemId: number; upToCheckpointId?: string | null } | null>;
  userRow(threadId: string, userIndex: number): Promise<{ id: number; text: string; attachments?: Attachment[]; checkpointId?: string | null } | null>;
  focusAfter(threadId: string, userIndex: number): Promise<string | null>;
  /** Deletes the item and every one after it; the chat moves up the list. */
  truncateFromItem(threadId: string, itemId: number): Promise<void>;
  has(threadId: string, text: string): Promise<boolean>;
  /** Swaps each first text for the second in every item of a chat. */
  rename(threadId: string, renames: [string, string][]): Promise<void>;
  load(threadId: string): Promise<ThreadItem[]>;
  search(query: string, limit: number): Promise<ContentHit[]>;
  searchScoped(query: string, search: TranscriptSearch): Promise<ScopedContentHit[]>;
  mentions(shownId: string): Promise<boolean>;
  copy(fromThreadId: string, toThreadId: string, beforeItemId?: number): Promise<void>;
}

/** A project to be made, its folders already checked where the files are. */
export interface NewProject {
  workspaceId: string;
  name: string;
  instructions: string;
  folderPath: string | null;
  mode: ThreadMode;
  extraFolders: string[];
}

/** What changes about a project: a field left out stays as it is. */
export interface ProjectChanges {
  name?: string;
  instructions?: string;
  folderPath?: string | null;
  extraFolders?: string[];
  workspaceId?: string;
  allowedCommands?: string[];
}

/** Where a chat belongs: the chat it works for (itself, unless it was spawned), what is kept of that chat, and its project. */
export interface ChatPlace {
  taskId: string;
  chat: { mode: ThreadMode; ownerId: string; workspaceId: string | null } | null;
  project: ProjectInfo | null;
}

export interface ProjectData {
  /** Sets up a library that has no workspace yet, and gives every chat without one a workspace. */
  seed(): Promise<void>;
  tree(): Promise<WorkspaceTree>;
  get(id: string): Promise<ProjectInfo | null>;
  createWorkspace(name: string): Promise<WorkspaceInfo>;
  renameWorkspace(id: string, name: string): Promise<void>;
  deleteWorkspace(id: string): Promise<string[]>;
  createProject(project: NewProject): Promise<ProjectInfo>;
  updateProject(id: string, changes: ProjectChanges): Promise<void>;
  /** Its chats stay, outside any project. Refused for a code project that still has chats. */
  deleteProject(id: string): Promise<void>;
  /** Adds a command prefix to those always allowed in the chat's project. */
  allowCommand(threadId: string, prefix: string): Promise<void>;
  placeOf(threadId: string): Promise<ChatPlace>;
}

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
  /** Makes the chat a side chat of where it was started from. */
  markSideChat(id: string, source: SideChatSource): Promise<ChatRecord | null>;
  /** Whether a generated title may still replace this one: nobody chose it, and none was written yet. */
  canRetitle(id: string): Promise<boolean>;
  /** Null when the title was not replaced. */
  setGeneratedTitle(id: string, title: string): Promise<ChatRecord | null>;
  /** The user names the chat: no generated title replaces it from now on. */
  rename(id: string, title: string): Promise<ChatRecord | null>;
  /** Its transcript, documents and other records go with it. */
  delete(id: string): Promise<void>;
}

export type {
  StoredArtifact,
  ArtifactBase,
  NewFile,
  EditStamp,
  NewArtifact,
  ArtifactChange,
  SaveOutcome,
  ArtifactData,
  StoredAttachment,
  AttachmentData
} from './artifact-types';

/** The families of the core's data whose content is partly in blob storage. */
export interface FileData {
  artifacts: ArtifactData;
  attachments: AttachmentData;
}

/** The families of the core's data. */
export interface CoreData extends FileData {
  checkpoints: CheckpointData;
  threads: ThreadData;
  usage: UsageData;
  claims: ClaimData;
  comments: CommentData;
  transcripts: TranscriptData;
  projects: ProjectData;
}
