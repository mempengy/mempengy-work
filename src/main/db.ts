import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { PermissionMode, ThreadMode } from '../shared/events';
import type { Queue } from '../shared/queue';
import type { SideChatInfo, SideChatSource, ThreadRow } from '../shared/ipc';
import { and, desc, eq, inArray, isNotNull, isNull, notExists, sql, type SQLWrapper } from 'drizzle-orm';
import { OWNED_KINDS, ownerChatOf } from './chat-owner';
import { orm } from './migrations';
import { kindsWith } from '../shared/thread-kinds';
import { chatModes, sideChats, threadMeta, threads, type ThreadKind, type TitleSource } from './schema';
import { copy } from '../themes/active';

/** What a chat list row carries. */
export const threadRow = {
  id: threads.id,
  title: threads.title,
  workspace: threads.workspace,
  workspaceId: threads.workspaceId,
  projectId: threads.projectId,
  parentId: threads.parentThreadId,
  model: threads.model,
  mode: threads.mode,
  plan: threads.plan,
  /** The modes features have switched on for the chat, by feature id. */
  modes: sql<string>`(SELECT COALESCE(group_concat(feature), '') FROM chat_modes WHERE thread_id = ${threads.id})`.mapWith((joined) =>
    joined ? String(joined).split(',') : []
  ),
  permission: threads.permission,
  sandbox: threads.sandbox,
  updatedAt: threads.updatedAt
};

/** What a chat summary row carries for cross-chat inspection. */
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

const chatSummaryRow = {
  id: threads.id,
  title: threads.title,
  kind: threads.kind,
  mode: threads.mode,
  projectId: threads.projectId,
  workspaceId: threads.workspaceId,
  parentId: threads.parentThreadId,
  updatedAt: threads.updatedAt
};

/** A chat of one of these kinds belongs to another chat: it is left out of the chat list and of search. */
const HIDDEN_KINDS: ThreadKind[] = ['side', 'agent'];
/** Chats of their own that follow the sandbox choice of the chat that started them, until they make one. */
const sandboxHeirs = (): readonly ThreadKind[] => kindsWith('inheritsSandbox');
const internalKinds = (): ThreadKind[] => ['side', 'agent', ...kindsWith('isInternal')];

/** The condition that a chat of this kind is one of the user's own, not hidden. `IS NOT` keeps a chat whose kind is not known yet. */
export const listed = (kind: SQLWrapper) => and(...HIDDEN_KINDS.map((hidden) => sql`${kind} IS NOT ${hidden}`))!;

/** Excludes side chats and the chats features run for others or keep for themselves (a feature's `isInternal` kinds). `IS NOT` keeps rows whose kind is not known yet. */
export const userChatsOnly = (kind: SQLWrapper) => and(...internalKinds().map((hidden) => sql`${kind} IS NOT ${hidden}`))!;

/** The chats: what each is, what it is called, how it is set up and what waits in it. What was said in them is in `TranscriptStore`. */
export class ThreadStore {
  private orm;

  constructor(db: DatabaseSync) {
    this.orm = orm(db);
  }

  get(id: string): ThreadRow | null {
    return this.orm.select(threadRow).from(threads).where(eq(threads.id, id)).get() ?? null;
  }

  create(
    workspace: string | null,
    model: string,
    {
      title,
      titleSource = title === undefined ? 'default' : 'user',
      projectId = null,
      parentId = null,
      workspaceId = null,
      mode = 'work',
      permission = null,
      sandbox = null
    }: {
      title?: string;
      /** A given title counts as chosen unless this says otherwise. */
      titleSource?: TitleSource;
      projectId?: string | null;
      parentId?: string | null;
      workspaceId?: string | null;
      mode?: ThreadMode;
      permission?: PermissionMode | null;
      sandbox?: boolean | null;
    } = {}
  ): ThreadRow {
    const now = Date.now();
    const id = randomUUID();
    const shownTitle = title ?? copy.system.chats.newTitle;
    this.orm
      .insert(threads)
      .values({
        id,
        title: shownTitle,
        titleSource,
        kind: 'chat',
        workspace,
        workspaceId,
        projectId,
        parentThreadId: parentId,
        model,
        mode,
        permission,
        sandbox,
        createdAt: now,
        updatedAt: now
      })
      .run();

    return { id, title: shownTitle, workspace, workspaceId, projectId, parentId, model, mode, plan: false, modes: [], permission, sandbox, updatedAt: now };
  }

  /** What a chat remembers beside its transcript: messages waiting to be sent, and the last context usage. */
  meta(threadId: string): { queue?: Queue; usage?: { input: number; limit: number } } {
    const row = this.orm.select({ queue: threadMeta.queue, usage: threadMeta.usage }).from(threadMeta).where(eq(threadMeta.threadId, threadId)).get();

    return { queue: row?.queue ? JSON.parse(row.queue) : undefined, usage: row?.usage ? JSON.parse(row.usage) : undefined };
  }

  /** An empty queue is not stored. */
  setQueue(threadId: string, queue: Queue) {
    this.setMeta(threadId, 'queue', queue.items.length || queue.paused ? JSON.stringify(queue) : null);
  }

  setUsage(threadId: string, usage: { input: number; limit: number } | null) {
    this.setMeta(threadId, 'usage', usage ? JSON.stringify(usage) : null);
  }

  private setMeta(threadId: string, column: 'queue' | 'usage', value: string | null) {
    this.orm
      .insert(threadMeta)
      .values({ threadId, [column]: value })
      .onConflictDoUpdate({ target: threadMeta.threadId, set: { [column]: value } })
      .run();
  }

  /** The id of every chat, hidden ones too. */
  allIds(): string[] {
    return (this.orm.select({ id: threads.id }).from(threads).all() as { id: string }[]).map((row) => row.id);
  }

  list(): ThreadRow[] {
    return this.orm
      .select(threadRow)
      .from(threads)
      .where(listed(threads.kind))
      .orderBy(desc(threads.updatedAt), desc(sql`rowid`))
      .all();
  }

  /** Sidebar pages use the same stable ordering and visibility rules as the full list. */
  page(offset: number, size: number) {
    const limit = Math.min(500, Math.max(1, Math.trunc(size)));
    const rows = this.orm
      .select(threadRow)
      .from(threads)
      .where(listed(threads.kind))
      .orderBy(desc(threads.updatedAt), desc(sql`rowid`))
      .limit(limit + 1)
      .offset(Math.max(0, Math.trunc(offset)))
      .all();

    return { rows: rows.slice(0, limit), more: rows.length > limit };
  }

  /** Titles match a prefix of every word, even for chats outside the loaded sidebar pages. */
  searchTitles(query: string, mode: ThreadMode): ThreadRow[] {
    const words = query
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .match(/[\p{L}\p{N}]+/gu);
    if (!words) {
      return [];
    }

    const match = words.map((word) => `"${word}"*`).join(' ');
    const ids = sql`(select thread_id from thread_titles where thread_titles match ${match})`;

    return this.orm
      .select(threadRow)
      .from(threads)
      .where(and(listed(threads.kind), eq(threads.mode, mode), inArray(threads.id, ids)))
      .orderBy(desc(threads.updatedAt), desc(sql`rowid`))
      .limit(8)
      .all();
  }

  /** Summary metadata for one chat. */
  summary(id: string): ChatSummaryRow | null {
    return this.orm.select(chatSummaryRow).from(threads).where(eq(threads.id, id)).get() ?? null;
  }

  /** Lists chats scoped by project, workspace, or parent thread, optionally including internal threads (workers, agents, side chats). */
  listScoped({
    projectId,
    workspaceId,
    parentThreadId,
    includeInternal = false,
    limit = 50
  }: {
    projectId?: string | null;
    workspaceId?: string | null;
    parentThreadId?: string | null;
    includeInternal?: boolean;
    limit?: number;
  } = {}): ChatSummaryRow[] {
    const conditions = [];
    if (parentThreadId !== undefined && parentThreadId !== null) {
      conditions.push(eq(threads.parentThreadId, parentThreadId));
    } else {
      if (projectId) {
        conditions.push(eq(threads.projectId, projectId));
      } else if (workspaceId) {
        conditions.push(eq(threads.workspaceId, workspaceId));
      }

      if (!includeInternal) {
        conditions.push(userChatsOnly(threads.kind));
      }
    }

    return this.orm
      .select(chatSummaryRow)
      .from(threads)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(threads.updatedAt), desc(sql`${threads}.rowid`))
      .limit(limit)
      .all();
  }

  /**
   * Chats a feature ran for a chat that is gone (an expert's work log): they are deleted with it, and this finds those that were not. A
   * fork also has a missing parent, but is a chat of its own.
   */
  orphanedAgentChats(): string[] {
    return this.orm
      .select({ id: threads.id })
      .from(threads)
      .where(
        and(eq(threads.kind, 'agent'), isNotNull(threads.parentThreadId), notExists(sql`(SELECT 1 FROM threads p WHERE p.id = ${threads.parentThreadId})`))
      )
      .all()
      .map((row) => row.id);
  }

  /** Side chats and agents have their own transcript and checkpoints, but share the resources of the chat they belong to. */
  resourceThreadId(threadId: string): string {
    return ownerChatOf(this.orm, threadId);
  }

  move(id: string, projectId: string | null) {
    if (projectId) {
      this.orm
        .update(threads)
        .set({ projectId, workspaceId: sql`(SELECT workspace_id FROM projects WHERE id = ${projectId})` })
        .where(eq(threads.id, id))
        .run();
    } else {
      this.orm.update(threads).set({ projectId: null }).where(eq(threads.id, id)).run();
    }
  }

  moveWorkspace(id: string, workspaceId: string | null) {
    this.orm.update(threads).set({ workspaceId, projectId: null }).where(eq(threads.id, id)).run();
  }

  setPlan(id: string, on: boolean) {
    this.orm.update(threads).set({ plan: on }).where(eq(threads.id, id)).run();
  }

  /** A feature switches one of its modes on or off for a chat. */
  setMode(id: string, feature: string, on: boolean) {
    if (on) {
      this.orm.insert(chatModes).values({ threadId: id, feature }).onConflictDoNothing().run();
    } else {
      this.orm
        .delete(chatModes)
        .where(and(eq(chatModes.threadId, id), eq(chatModes.feature, feature)))
        .run();
    }
  }

  hasMode(id: string, feature: string): boolean {
    return !!this.orm
      .select({ feature: chatModes.feature })
      .from(chatModes)
      .where(and(eq(chatModes.threadId, id), eq(chatModes.feature, feature)))
      .get();
  }

  setPermission(id: string, permission: PermissionMode) {
    this.orm.update(threads).set({ permission }).where(eq(threads.id, id)).run();
  }

  setSandbox(id: string, isEnabled: boolean) {
    this.orm.update(threads).set({ sandbox: isEnabled }).where(eq(threads.id, id)).run();
  }

  /**
   * The sandbox choice that applies to a chat: its own, else that of the chat it works for (a side chat's or agent's owner,
   * the chat that started one of an `inheritsSandbox` kind). Null when none of them chose, so the setting applies.
   */
  sandboxChoice(id: string): boolean | null {
    const seen = new Set<string>();
    let current: string | undefined = ownerChatOf(this.orm, id);
    while (current && !seen.has(current)) {
      seen.add(current);
      const row = this.orm.select({ sandbox: threads.sandbox }).from(threads).where(eq(threads.id, current)).get();
      if (row && row.sandbox !== null) {
        return row.sandbox;
      }

      const parent = this.orm.select({ kind: threads.kind, parent: threads.parentThreadId }).from(threads).where(eq(threads.id, current)).get();
      current = parent?.kind && sandboxHeirs().includes(parent.kind) && parent.parent ? ownerChatOf(this.orm, parent.parent) : undefined;
    }

    return null;
  }

  /** The chat and every chat whose sandbox follows its choice: none of them may be running when it changes. */
  sandboxFollowers(id: string): string[] {
    const found = new Set([id]);
    for (const current of found) {
      const owned = this.orm
        .select({ id: threads.id })
        .from(threads)
        .where(and(eq(threads.parentThreadId, current), inArray(threads.kind, [...OWNED_KINDS])))
        .all();
      const helpers = this.orm
        .select({ id: threads.id })
        .from(threads)
        .where(and(eq(threads.parentThreadId, current), inArray(threads.kind, [...sandboxHeirs()]), isNull(threads.sandbox)))
        .all();
      for (const follower of [...owned, ...helpers]) {
        if (follower.id) {
          found.add(follower.id);
        }
      }
    }

    return [...found];
  }

  setModel(id: string, model: string) {
    this.orm.update(threads).set({ model }).where(eq(threads.id, id)).run();
  }

  /** Whether a generated title may still replace this one: nobody chose it, and none was written yet. */
  canRetitle(id: string): boolean {
    const source = this.titleSource(id);

    return source === 'default' || source === 'provisional';
  }

  /** The first message names the chat until a better title is written. A chat that already has a title of its own keeps it. */
  setProvisionalTitle(id: string, title: string) {
    if (title && this.titleSource(id) === 'default') {
      this.setTitle(id, title, 'provisional');
    }
  }

  /** Set a generated title, but only while the thread still has its provisional one. Side chats start with one made from their source. */
  setGeneratedTitle(id: string, title: string): boolean {
    if (!title.trim() || !this.canRetitle(id)) {
      return false;
    }

    this.setTitle(id, title, 'generated');

    return true;
  }

  private titleSource(id: string): TitleSource | null {
    return this.orm.select({ source: threads.titleSource }).from(threads).where(eq(threads.id, id)).get()?.source ?? null;
  }

  /** The user names the chat: no generated title replaces it from now on. */
  rename(id: string, title: string) {
    this.setTitle(id, title, 'user');
  }

  private setTitle(id: string, title: string, titleSource: TitleSource) {
    this.orm
      .update(threads)
      .set({ title: title.trim() || copy.system.artifacts.untitled, titleSource })
      .where(eq(threads.id, id))
      .run();
  }

  /** Something happened in the chat: it moves up the list. */
  touch(id: string) {
    this.orm.update(threads).set({ updatedAt: Date.now() }).where(eq(threads.id, id)).run();
  }

  /** Its transcript, documents and other records go with it. */
  delete(id: string) {
    this.orm.delete(threads).where(eq(threads.id, id)).run();
  }

  /** A new thread set up like `sourceId`, with nothing said in it yet: `TranscriptStore.copy` brings the messages. */
  clone(sourceId: string, { title, titleSource, parentId = sourceId }: { title?: string; titleSource?: TitleSource; parentId?: string } = {}): ThreadRow {
    const source = this.get(sourceId);
    if (!source) {
      throw new Error(copy.system.chats.conversationNotFound);
    }

    return this.create(source.workspace, source.model, {
      title: title ?? (source.title.endsWith(' (fork)') ? source.title : copy.system.chats.forkTitle(source.title)),
      titleSource,
      projectId: source.projectId,
      parentId,
      workspaceId: source.workspaceId,
      mode: source.mode,
      permission: source.permission,
      sandbox: source.sandbox
    });
  }

  /** What the chat is, when a feature takes it over (a side chat has its own call, which also records its source). */
  setKind(threadId: string, kind: ThreadKind) {
    this.orm.update(threads).set({ kind }).where(eq(threads.id, threadId)).run();
  }

  markSideChat(threadId: string, source: SideChatSource) {
    this.orm.transaction((tx) => {
      tx.insert(sideChats).values({ threadId, sourceType: source.type, sourceLabel: source.label, quote: source.quote }).run();
      tx.update(threads).set({ kind: 'side' }).where(eq(threads.id, threadId)).run();
    });
  }

  sideChats(parentId: string): SideChatInfo[] {
    const rows = this.orm
      .select({ ...threadRow, sourceType: sideChats.sourceType, sourceLabel: sideChats.sourceLabel, quote: sideChats.quote })
      .from(sideChats)
      .innerJoin(threads, eq(threads.id, sideChats.threadId))
      .where(eq(threads.parentThreadId, parentId))
      .orderBy(desc(threads.updatedAt), desc(sql`${threads}.rowid`))
      .all();

    return rows.map(({ sourceType, sourceLabel, quote, ...thread }) => ({
      thread,
      source: { type: sourceType as SideChatSource['type'], label: sourceLabel, quote }
    }));
  }
}
