// The working side of the chats: what is kept of them is asked of the data operations, and what has to be read at once (by hooks that
// cannot wait) comes from a directory of the chats held here.
import type { PermissionMode, ThreadMode } from '@mempengy/shared/events';
import type { Queue } from '@mempengy/shared/queue';
import type { SideChatInfo, ThreadRow } from '@mempengy/shared/ipc';
import { kindsWith } from '@mempengy/shared/thread-kinds';
import { copy } from '@mempengy/themes/active';
import { OWNED_KINDS } from './chat-owner';
import type { ChatCut, ChatFork, ChatNotices, ChatRecord, ForkedChat, ChatScopeFilter, ChatSummaryRow, ContextUsage, NewChat, ThreadData } from './data/types';
import { currentOwnerId, isUnscopedNow, LOCAL_OWNER_ID, runAsOwner } from './ownership';

export type { ChatSummaryRow };

/** Chats of their own that follow the sandbox choice of the chat that started them, until they make one. */
const sandboxHeirs = () => kindsWith('inheritsSandbox');

/** What the directory holds of a chat. */
export interface CachedThreadMeta {
  id: string;
  /** Whose chat it is. */
  ownerId: string;
  title: string;
  kind: ChatRecord['kind'];
  mode: ThreadMode;
  plan: boolean;
  permission: PermissionMode | null;
  sandbox: boolean | null;
  parentId: string | null;
  /** The workspace the chat is in, when it is in one. */
  workspaceId: string | null;
  model: string;
  modes: Set<string>;
}

function toThreadRow({ ownerId: _owner, kind: _kind, ...row }: ChatRecord): ThreadRow {
  return row;
}

/** The chats: what each is, what it is called, how it is set up and what waits in it. What was said in them is in `TranscriptStore`. */
export class ThreadStore {
  private readonly directory = new Map<string, CachedThreadMeta>();

  constructor(
    private readonly kept: ThreadData,
    notices: ChatNotices,
    private readonly maxCached = Infinity
  ) {
    notices.subscribe(({ id, chat }) => {
      if (chat) {
        this.record(chat);
      } else {
        this.directory.delete(id);
      }
    });
  }

  private record(chat: ChatRecord): void {
    if (!this.directory.has(chat.id) && this.directory.size >= this.maxCached) {
      const oldest = this.directory.keys().next().value;
      if (oldest !== undefined) {
        this.directory.delete(oldest);
      }
    }

    this.directory.set(chat.id, {
      id: chat.id,
      ownerId: chat.ownerId,
      title: chat.title,
      kind: chat.kind,
      mode: chat.mode,
      plan: chat.plan,
      permission: chat.permission,
      sandbox: chat.sandbox,
      parentId: chat.parentId ?? null,
      workspaceId: chat.workspaceId,
      model: chat.model,
      modes: new Set(chat.modes)
    });
  }

  /** Notes what each chat is now and gives back what a window is shown of it. */
  private shown(chats: ChatRecord[]): ThreadRow[] {
    for (const chat of chats) {
      this.record(chat);
    }

    return chats.map(toThreadRow);
  }

  private apply(chat: ChatRecord | null): void {
    if (chat) {
      this.record(chat);
    }
  }

  /** Fills the directory, once at start, with every chat this process answers for. */
  prime(chats: ChatRecord[]): void {
    this.directory.clear();
    this.shown(chats);
  }

  /** What a chat is, for hooks that cannot wait. */
  cached(id: string): CachedThreadMeta | null {
    return this.directory.get(id) ?? null;
  }

  /** Whose chat this is, when it is known. */
  ownerOf(id: string): string | undefined {
    return this.directory.get(id)?.ownerId;
  }

  /**
   * Whether the caller may act on the chat: it is theirs, or nobody is asking as a user. A chat that is not known is the single-user
   * app's to name (a feature may use an id before the chat is saved) and nobody else's.
   */
  isVisibleToCaller(id: string): boolean {
    if (isUnscopedNow()) {
      return true;
    }

    const ownerId = this.ownerOf(id);

    return ownerId === undefined ? currentOwnerId() === LOCAL_OWNER_ID : ownerId === currentOwnerId();
  }

  /**
   * Runs `work` as the chat's owner. For what is done about a chat with no request behind it (a timer, a listener, a hook), where the
   * owner of the stack is nobody's. A chat that is not known leaves the owner as it is.
   */
  runForChat<Result>(id: string, work: () => Result): Result {
    const ownerId = this.ownerOf(id);

    return ownerId === undefined ? work() : runAsOwner(ownerId, work);
  }

  /** The chats in the directory, for startup orphan sweeps. */
  cachedIds(): string[] {
    return [...this.directory.keys()];
  }

  /** The chat whose documents, folder and project this one works in (matches `resourceThreadId`). */
  cachedResourceThreadId(threadId: string): string {
    const seen = new Set<string>();
    let current: string | undefined = threadId;
    while (current && !seen.has(current)) {
      seen.add(current);
      const chat = this.directory.get(current);
      if (chat?.kind && OWNED_KINDS.includes(chat.kind) && chat.parentId) {
        current = chat.parentId;
        continue;
      }

      return current;
    }

    return threadId;
  }

  /** Matches `sandboxChoice`. */
  cachedSandboxChoice(id: string): boolean | null {
    const seen = new Set<string>();
    let current: string | undefined = this.cachedResourceThreadId(id);
    while (current && !seen.has(current)) {
      seen.add(current);
      const chat = this.directory.get(current);
      if (chat && chat.sandbox !== null) {
        return chat.sandbox;
      }

      current = chat?.kind && sandboxHeirs().includes(chat.kind) && chat.parentId ? this.cachedResourceThreadId(chat.parentId) : undefined;
    }

    return null;
  }

  /** Matches `hasMode`. */
  cachedHasMode(id: string, feature: string): boolean {
    return this.directory.get(id)?.modes.has(feature) ?? false;
  }

  async get(id: string): Promise<ThreadRow | null> {
    const chat = await this.kept.get(id);

    return chat && this.shown([chat])[0];
  }

  async create(
    workspace: string | null,
    model: string,
    {
      title,
      titleSource = title == null ? 'default' : 'user',
      projectId = null,
      parentId = null,
      workspaceId = null,
      mode = 'work',
      permission = null,
      sandbox = null
    }: Partial<Omit<NewChat, 'workspace' | 'model' | 'title'>> & {
      title?: string;
      /** A given title counts as chosen unless this says otherwise. */
      titleSource?: NewChat['titleSource'];
    } = {}
  ): Promise<ThreadRow> {
    const chat = await this.kept.create({
      title: title ?? copy.system.chats.newTitle,
      titleSource,
      workspace,
      model,
      projectId,
      parentId,
      workspaceId,
      mode,
      permission,
      sandbox
    });

    return this.shown([chat])[0];
  }

  meta(threadId: string): Promise<{ queue?: Queue; usage?: ContextUsage }> {
    return this.kept.meta(threadId);
  }

  setQueue(threadId: string, queue: Queue): Promise<void> {
    return this.kept.setQueue(threadId, queue);
  }

  setUsage(threadId: string, usage: ContextUsage | null): Promise<void> {
    return this.kept.setUsage(threadId, usage);
  }

  async list(): Promise<ThreadRow[]> {
    return this.shown(await this.kept.list());
  }

  async page(offset: number, size: number): Promise<{ rows: ThreadRow[]; more: boolean }> {
    const { rows, more } = await this.kept.page(offset, size);

    return { rows: this.shown(rows), more };
  }

  /** Titles match a prefix of every word, even for chats outside the loaded sidebar pages. */
  async searchTitles(query: string, mode: ThreadMode): Promise<ThreadRow[]> {
    return this.shown(await this.kept.searchTitles(query, mode));
  }

  summary(id: string): Promise<ChatSummaryRow | null> {
    return this.kept.summary(id);
  }

  listScoped(filter: ChatScopeFilter = {}): Promise<ChatSummaryRow[]> {
    return this.kept.listScoped(filter);
  }

  /** Chats a feature ran for a chat that is gone (an expert's work log): they are deleted with it, and this finds those that were not. */
  orphanedAgentChats(): Promise<string[]> {
    return this.kept.orphanedAgentChats();
  }

  /** Side chats and agents have their own transcript and checkpoints, but share the resources of the chat they belong to. */
  resourceThreadId(threadId: string): Promise<string> {
    return this.kept.resourceThreadId(threadId);
  }

  async move(id: string, projectId: string | null): Promise<void> {
    this.apply(await this.kept.move(id, projectId));
  }

  async moveWorkspace(id: string, workspaceId: string | null): Promise<void> {
    this.apply(await this.kept.moveWorkspace(id, workspaceId));
  }

  async setPlan(id: string, isOn: boolean): Promise<void> {
    this.apply(await this.kept.setPlan(id, isOn));
  }

  /** A feature switches one of its modes on or off for a chat. */
  async setMode(id: string, feature: string, isOn: boolean): Promise<void> {
    this.apply(await this.kept.setMode(id, feature, isOn));
  }

  hasMode(id: string, feature: string): Promise<boolean> {
    return this.kept.hasMode(id, feature);
  }

  async setPermission(id: string, permission: PermissionMode): Promise<void> {
    this.apply(await this.kept.setPermission(id, permission));
  }

  async setSandbox(id: string, isEnabled: boolean): Promise<void> {
    this.apply(await this.kept.setSandbox(id, isEnabled));
  }

  /**
   * The sandbox choice that applies to a chat: its own, else that of the chat it works for (a side chat's or agent's owner,
   * the chat that started one of an `inheritsSandbox` kind). Null when none of them chose, so the setting applies.
   */
  sandboxChoice(id: string): Promise<boolean | null> {
    return this.kept.sandboxChoice(id);
  }

  /** The chat and every chat whose sandbox follows its choice: none of them may be running when it changes. */
  sandboxFollowers(id: string): Promise<string[]> {
    return this.kept.sandboxFollowers(id);
  }

  async setModel(id: string, model: string): Promise<void> {
    this.apply(await this.kept.setModel(id, model));
  }

  canRetitle(id: string): Promise<boolean> {
    return this.kept.canRetitle(id);
  }

  /** Set a generated title, but only while the thread still has its provisional one. Side chats start with one made from their source. */
  async setGeneratedTitle(id: string, title: string): Promise<boolean> {
    const chat = await this.kept.setGeneratedTitle(id, title);
    this.apply(chat);

    return !!chat;
  }

  /** The user names the chat: no generated title replaces it from now on. */
  async rename(id: string, title: string): Promise<void> {
    this.apply(await this.kept.rename(id, title));
  }

  /** Its transcript, documents and other records go with it. */
  async delete(id: string): Promise<void> {
    await this.kept.delete(id);
    this.directory.delete(id);
  }

  /**
   * A new chat set up like `sourceId`, with what is asked for brought along. Without a title it is named after its source, and
   * without a parent it is the source's own.
   */
  async fork(
    sourceId: string,
    { title, titleSource = title == null ? 'default' : 'user', parentId = sourceId, ...brought }: Partial<ChatFork> & { parentId?: string } = {}
  ): Promise<Omit<ForkedChat, 'chat'> & { chat: ThreadRow }> {
    const source = await this.get(sourceId);
    if (!source) {
      throw new Error(copy.system.chats.conversationNotFound);
    }

    const { chat, documents, comments } = await this.kept.fork(sourceId, {
      ...brought,
      title: title ?? (source.title.endsWith(' (fork)') ? source.title : copy.system.chats.forkTitle(source.title)),
      titleSource,
      parentId
    });

    return { chat: this.shown([chat])[0], documents, comments };
  }

  /** Back to just before an item: see `ThreadData.rewind`. */
  async rewind(id: string, cut: ChatCut): Promise<void> {
    this.apply(await this.kept.rewind(id, cut));
  }

  /** What the chat is, when a feature takes it over (a side chat has its own call, which also records its source). */
  async setKind(threadId: string, kind: NonNullable<ChatRecord['kind']>): Promise<void> {
    this.apply(await this.kept.setKind(threadId, kind));
  }

  async sideChats(parentId: string): Promise<SideChatInfo[]> {
    const found = await this.kept.sideChats(parentId);

    return found.map(({ thread, source }) => ({ thread: this.shown([thread])[0], source }));
  }
}
