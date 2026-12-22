import { splitQuotes } from '../shared/quotes';
import { provisionalTitle } from '../shared/title';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { AgentEvent, PermissionMode, ThreadMode } from '../shared/events';
import type { Attachment } from '../shared/attachments';
import type { Queue } from '../shared/queue';
import { HIT_END, HIT_START } from '../shared/search';
import type { ContentHit, SideChatInfo, SideChatSource, ThreadItem, ThreadRow } from '../shared/ipc';
import { and, asc, desc, eq, like, gte, isNotNull, lt, notExists, sql, type SQLWrapper } from 'drizzle-orm';
import { ownerChatOf } from './chat-owner';
import { migrateDatabase, orm } from './migrations';
import { huddleMembers, items, sideChats, threadMeta, threads } from './schema';
import type { TurnRecord } from './snapshots';
import { copy } from '../themes/active';

/** What a chat list row carries. */
const threadRow = {
  id: threads.id,
  title: threads.title,
  workspace: threads.workspace,
  workspaceId: threads.workspaceId,
  projectId: threads.projectId,
  parentId: threads.parentThreadId,
  model: threads.model,
  mode: threads.mode,
  plan: threads.plan,
  huddle: threads.huddle,
  permission: threads.permission,
  updatedAt: threads.updatedAt
};

/** A chat with a row in one of these belongs to another chat: it is left out of the chat list and of search. */
const HIDDEN_CHATS = [sideChats, huddleMembers];

/** The condition that the chat with this id is one of the user's own, not hidden. */
const listed = (id: SQLWrapper) => and(...HIDDEN_CHATS.map((hidden) => notExists(sql`(SELECT 1 FROM ${hidden} WHERE ${hidden.threadId} = ${id})`)))!;

/** Threads and their transcript. Transcript = user messages + agent events, in order. */
export class ThreadStore {
  readonly db: DatabaseSync;
  private orm;
  private pending = new Map<string, { type: 'token' | 'thought'; ns: string[]; task?: string; text: string }>(); // coalesced token and reasoning runs

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL');
    migrateDatabase(this.db);
    this.orm = orm(this.db);
    this.db.exec('PRAGMA foreign_keys = ON');
  }

  /**
   * Chats whose log says a run started and never ended: the app quit or crashed mid-run. A run that stopped to ask the user
   * ends with `run_end` too (reason "interrupted"), so those are not listed.
   */
  orphanedRuns(): string[] {
    const rows = this.orm.all<{ thread_id: string }>(sql`
      SELECT thread_id FROM items i
      WHERE kind = 'event' AND json_extract(json, '$.type') = 'run_start'
        AND id = (SELECT MAX(j.id) FROM items j WHERE j.thread_id = i.thread_id AND j.kind = 'event' AND json_extract(j.json, '$.type') IN ('run_start', 'run_end'))`);

    return rows.map((r) => r.thread_id);
  }

  /** What a chat remembers beside its transcript: messages waiting to be sent, and the last context usage. */
  meta(threadId: string): { queue?: Queue; usage?: { input: number; limit: number } } {
    const r = this.orm.select({ queue: threadMeta.queue, usage: threadMeta.usage }).from(threadMeta).where(eq(threadMeta.threadId, threadId)).get();

    return { queue: r?.queue ? JSON.parse(r.queue) : undefined, usage: r?.usage ? JSON.parse(r.usage) : undefined };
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

  list(): ThreadRow[] {
    return this.orm
      .select(threadRow)
      .from(threads)
      .where(listed(threads.id))
      .orderBy(desc(threads.updatedAt), desc(sql`rowid`))
      .all();
  }

  /**
   * Chats that were a huddle member's work log whose parent chat is gone: their huddle records went with the parent, and the only mark
   * left is that the first thing said in them is the huddle's brief. A fork also has a missing parent, but never starts that way.
   */
  orphanedMemberChats(): string[] {
    return this.orm
      .select({ id: threads.id })
      .from(threads)
      .where(
        and(
          isNotNull(threads.parentThreadId),
          notExists(sql`(SELECT 1 FROM threads p WHERE p.id = ${threads.parentThreadId})`),
          listed(threads.id),
          sql`(SELECT json_extract(i.json, '$.text') FROM ${items} i WHERE i.thread_id = ${threads.id} AND i.kind = 'user' ORDER BY i.id LIMIT 1) LIKE '[Huddle] Goal:%'`
        )
      )
      .all()
      .map((r) => r.id);
  }

  /** Chats whose messages match `query`, best first, one hit per chat. Words match by prefix, so results follow the typing. */
  search(query: string, limit = 20): ContentHit[] {
    const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!words.length) {
      return [];
    }

    this.flushAll();
    const match = words.map((w, i) => `"${w}"${i === words.length - 1 ? '*' : ''}`).join(' ');
    // items_fts is a virtual table that the schema does not describe, so this one stays SQL.
    const rows = this.orm.all<ContentHit>(sql`
      SELECT f.thread_id AS threadId, snippet(items_fts, 0, ${HIT_START}, ${HIT_END}, '…', 14) AS snippet
      FROM items_fts f JOIN threads t ON t.id = f.thread_id
      WHERE items_fts MATCH ${match} AND ${listed(sql`t.id`)}
      ORDER BY rank LIMIT ${limit * 5}`);
    const seen = new Set<string>();

    return rows.filter((r) => !seen.has(r.threadId) && !!seen.add(r.threadId)).slice(0, limit);
  }

  /** Side chats and huddle members have their own transcript and checkpoints, but share the resources of the chat they belong to. */
  resourceThreadId(threadId: string): string {
    return ownerChatOf(this.orm, threadId);
  }

  get(id: string): ThreadRow | null {
    return this.orm.select(threadRow).from(threads).where(eq(threads.id, id)).get() ?? null;
  }

  create(
    workspace: string | null,
    model: string,
    title = copy.system.chats.newTitle,
    projectId: string | null = null,
    parentId: string | null = null,
    workspaceId: string | null = null,
    mode: ThreadMode = 'work',
    permission: PermissionMode | null = null
  ): ThreadRow {
    const now = Date.now();
    const id = randomUUID();
    this.orm
      .insert(threads)
      .values({ id, title, workspace, workspaceId, projectId, parentThreadId: parentId, model, mode, permission, createdAt: now, updatedAt: now })
      .run();

    return { id, title, workspace, workspaceId, projectId, parentId, model, mode, plan: false, huddle: false, permission, updatedAt: now };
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

  setHuddleMode(id: string, on: boolean) {
    this.orm.update(threads).set({ huddle: on }).where(eq(threads.id, id)).run();
  }

  setPermission(id: string, permission: PermissionMode) {
    this.orm.update(threads).set({ permission }).where(eq(threads.id, id)).run();
  }

  setModel(id: string, model: string) {
    this.orm.update(threads).set({ model }).where(eq(threads.id, id)).run();
  }

  /**
   * The first message, if the thread still carries the title made from it. A thread the user renamed, or that already has
   * a written title, returns null, so a generated title never overwrites a chosen one.
   */
  untitled(id: string): { text: string } | null {
    const first = this.orm
      .select({ json: items.json })
      .from(items)
      .where(and(eq(items.threadId, id), eq(items.kind, 'user')))
      .orderBy(asc(items.id))
      .limit(1)
      .get();
    const row = this.orm.select({ title: threads.title }).from(threads).where(eq(threads.id, id)).get();
    if (!first || !row) {
      return null;
    }

    const j = JSON.parse(first.json) as { text: string; attachments?: { name: string }[] };

    return row.title === provisionalTitle(j.text, j.attachments?.[0]?.name) ? { text: j.text } : null;
  }

  /** Set a generated title, but only while the thread still has its provisional one. */
  setGeneratedTitle(id: string, title: string): boolean {
    if (!this.untitled(id)) {
      return false;
    }

    this.rename(id, title);

    return true;
  }

  rename(id: string, title: string) {
    this.orm
      .update(threads)
      .set({ title: title.trim() || copy.system.artifacts.untitled })
      .where(eq(threads.id, id))
      .run();
  }

  delete(id: string) {
    this.pending.delete(id);
    this.orm.delete(threads).where(eq(threads.id, id)).run();
  }

  /** Whether any saved transcript still refers to this shown item. */
  mentions(shownId: string): boolean {
    return !!this.orm
      .select({ id: items.id })
      .from(items)
      .where(like(items.json, `%${shownId}%`))
      .limit(1)
      .get();
  }

  private touch(id: string) {
    this.orm.update(threads).set({ updatedAt: Date.now() }).where(eq(threads.id, id)).run();
  }

  appendUser(
    threadId: string,
    text: string,
    attachments: Attachment[] = [],
    checkpointId?: string | null,
    quiet = false,
    replyTo?: string,
    focusHatId?: string
  ) {
    this.flush(threadId);
    const payload: { text: string; attachments?: Attachment[]; checkpointId?: string | null; quiet?: boolean; replyTo?: string; focusHatId?: string } = {
      text
    };
    if (focusHatId) {
      payload.focusHatId = focusHatId;
    }

    if (quiet) {
      payload.quiet = true;
    }

    if (replyTo) {
      payload.replyTo = replyTo;
    }

    if (attachments.length) {
      payload.attachments = attachments;
    }

    if (checkpointId !== undefined) {
      payload.checkpointId = checkpointId;
    }

    const id = this.insert(threadId, 'user', payload);
    // First message names the thread.
    const row = this.orm.select({ title: threads.title }).from(threads).where(eq(threads.id, threadId)).get();
    if (row?.title === 'New chat') {
      this.rename(threadId, provisionalTitle(text, attachments[0]?.name));
    }

    this.touch(threadId);

    return id;
  }

  /**
   * Remember what the folder looked like when this message was sent (`start`) or when its turn ended (`end`). Kept on the
   * message itself, so a rewind or a fork takes them along with it.
   */
  setTurnTrees(itemId: number, trees: Partial<TurnRecord>) {
    const row = this.orm
      .select({ json: items.json })
      .from(items)
      .where(and(eq(items.id, itemId), eq(items.kind, 'user')))
      .get();
    if (!row) {
      return;
    }

    const j = JSON.parse(row.json) as { turn?: Partial<TurnRecord> };
    const folders = { ...j.turn?.folders };
    for (const [folder, t] of Object.entries(trees.folders ?? {})) {
      folders[folder] = { ...folders[folder], ...t };
    }

    j.turn = {
      ...j.turn,
      ...Object.fromEntries(Object.entries(trees).filter(([, v]) => v !== undefined)),
      ...(Object.keys(folders).length ? { folders } : {})
    };
    this.orm
      .update(items)
      .set({ json: JSON.stringify(j) })
      .where(eq(items.id, itemId))
      .run();
  }

  /** What the folder looked like around one turn, or null when that message is gone. */
  turnOf(itemId: number): TurnRecord | null {
    const row = this.orm
      .select({ json: items.json })
      .from(items)
      .where(and(eq(items.id, itemId), eq(items.kind, 'user')))
      .get();
    if (!row) {
      return null;
    }

    const t = (JSON.parse(row.json) as { turn?: Partial<TurnRecord> }).turn;

    return { ...t, start: t?.start ?? null, end: t?.end ?? null };
  }

  /** The newest user message of a chat, which a turn that outlived the app belongs to. */
  latestUserItem(threadId: string): number | null {
    return (
      this.orm
        .select({ id: items.id })
        .from(items)
        .where(and(eq(items.threadId, threadId), eq(items.kind, 'user')))
        .orderBy(desc(items.id))
        .limit(1)
        .get()?.id ?? null
    );
  }

  /** What the folder looked like around every turn from the given user message (0-based) on. */
  turnsFrom(threadId: string, userIndex: number): (TurnRecord & { id: number })[] {
    this.flush(threadId);
    const rows = this.orm
      .select({ id: items.id, json: items.json })
      .from(items)
      .where(and(eq(items.threadId, threadId), eq(items.kind, 'user')))
      .orderBy(asc(items.id))
      .limit(10_000)
      .offset(Math.max(0, userIndex))
      .all();

    return rows.map((r) => {
      const t = (JSON.parse(r.json) as { turn?: Partial<TurnRecord> }).turn;

      return { ...t, id: r.id, start: t?.start ?? null, end: t?.end ?? null };
    });
  }

  /**
   * If the chat ends with one or more manual compactions (no user message, text or tool work after them),
   * returns the cut just before the earliest of them so a fork keeps the uncompacted conversation.
   */
  trailingCompactionCut(threadId: string): { beforeItemId: number; upToCheckpointId?: string | null } | null {
    this.flush(threadId);
    const rows = this.orm
      .select({ id: items.id, kind: items.kind, json: items.json })
      .from(items)
      .where(eq(items.threadId, threadId))
      .orderBy(desc(items.id))
      .all();
    let cut: { beforeItemId: number; upToCheckpointId?: string | null } | null = null;
    let inCompactRun = false;
    for (const r of rows) {
      if (r.kind !== 'event') {
        break;
      }

      const ev = JSON.parse(r.json) as { type?: string; checkpointId?: string | null };
      if (ev.type === 'run_end') {
        continue;
      }

      if (ev.type === 'compacted') {
        cut = { beforeItemId: r.id, upToCheckpointId: ev.checkpointId };
        inCompactRun = true;
        continue;
      }

      if (ev.type === 'thought' && inCompactRun) {
        continue;
      }

      if (ev.type === 'run_start' && inCompactRun && cut) {
        cut.beforeItemId = r.id;
        inCompactRun = false;
        continue;
      }

      break;
    }

    return cut;
  }

  /** Locate the Nth user message row (0-based) for a thread. */
  userRow(threadId: string, userIndex: number): { id: number; text: string; attachments?: Attachment[]; checkpointId?: string | null } | null {
    this.flush(threadId);
    if (userIndex < 0) {
      return null;
    }

    const row = this.orm
      .select({ id: items.id, json: items.json })
      .from(items)
      .where(and(eq(items.threadId, threadId), eq(items.kind, 'user')))
      .orderBy(asc(items.id))
      .limit(1)
      .offset(userIndex)
      .get();
    if (!row) {
      return null;
    }

    const j = JSON.parse(row.json) as { text: string; attachments?: Attachment[]; checkpointId?: string | null };

    return { id: row.id, text: j.text, attachments: j.attachments, checkpointId: j.checkpointId };
  }

  /** The expert the user was talking to once the Nth user message (0-based) was sent: null when that message went to nobody in particular, or there is no such message. */
  focusAfter(threadId: string, userIndex: number): string | null {
    this.flush(threadId);
    if (userIndex < 0) {
      return null;
    }

    const row = this.orm
      .select({ json: items.json })
      .from(items)
      .where(and(eq(items.threadId, threadId), eq(items.kind, 'user')))
      .orderBy(asc(items.id))
      .limit(1)
      .offset(userIndex)
      .get();

    return row ? ((JSON.parse(row.json) as { focusHatId?: string }).focusHatId ?? null) : null;
  }

  /** Delete the user message at `itemId` and every item after it in the thread. */
  truncateFromItem(threadId: string, itemId: number) {
    this.pending.delete(threadId);
    this.orm
      .delete(items)
      .where(and(eq(items.threadId, threadId), gte(items.id, itemId)))
      .run();
    this.touch(threadId);
  }

  /**
   * Create a new thread containing a copy of `sourceId`'s transcript (either strictly before `beforeItemId`,
   * or the entire transcript when `beforeItemId` is omitted).
   */
  clone(sourceId: string, beforeItemId?: number, title?: string, copyTranscript = true, parentId: string = sourceId): ThreadRow {
    this.flush(sourceId);
    const src = this.get(sourceId);
    if (!src) {
      throw new Error(copy.system.chats.conversationNotFound);
    }

    const forkTitle = title ?? (src.title.endsWith(' (fork)') ? src.title : copy.system.chats.forkTitle(src.title));
    const row = this.create(src.workspace, src.model, forkTitle, src.projectId, parentId, src.workspaceId, src.mode, src.permission);
    const source = !copyTranscript
      ? []
      : this.orm
          .select({ kind: items.kind, json: items.json, at: items.at })
          .from(items)
          .where(beforeItemId !== undefined ? and(eq(items.threadId, sourceId), lt(items.id, beforeItemId)) : eq(items.threadId, sourceId))
          .orderBy(asc(items.id))
          .all();
    this.orm.transaction((tx) => {
      // In batches, to stay under SQLite's limit on bound values per statement.
      for (let i = 0; i < source.length; i += 500) {
        tx.insert(items)
          .values(source.slice(i, i + 500).map((it) => ({ ...it, threadId: row.id })))
          .run();
      }
    });

    return row;
  }

  /** Whether a saved transcript contains this text (an id), so a fork can tell which huddles it still has. */
  transcriptHas(threadId: string, text: string): boolean {
    this.flush(threadId);

    return !!this.orm
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.threadId, threadId), sql`instr(${items.json}, ${text}) > 0`))
      .limit(1)
      .get();
  }

  /** Swaps ids in a copied transcript for the ids of their copies (a huddle's marker points at the huddle it opened). */
  renameInTranscript(threadId: string, renames: Map<string, string>) {
    for (const [from, to] of renames) {
      this.orm
        .update(items)
        .set({ json: sql`replace(${items.json}, ${from}, ${to})` })
        .where(eq(items.threadId, threadId))
        .run();
    }
  }

  markSideChat(threadId: string, source: SideChatSource) {
    this.orm.insert(sideChats).values({ threadId, sourceType: source.type, sourceLabel: source.label, quote: source.quote }).run();
  }

  /** Side chats start with a source-based label; a generated title may replace it once. */
  sideChatTitlePending(threadId: string): boolean {
    const row = this.orm
      .select({ title: threads.title, sourceLabel: sideChats.sourceLabel })
      .from(sideChats)
      .innerJoin(threads, eq(threads.id, sideChats.threadId))
      .where(eq(sideChats.threadId, threadId))
      .get();

    return !!row && row.title === `Side chat · ${row.sourceLabel.slice(0, 42)}`;
  }

  setSideChatTitle(threadId: string, title: string): boolean {
    if (!title.trim() || !this.sideChatTitlePending(threadId)) {
      return false;
    }

    const changed = this.orm.update(threads).set({ title: title.trim(), updatedAt: Date.now() }).where(eq(threads.id, threadId)).run();

    return changed.changes > 0;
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

  appendEvent(threadId: string, e: AgentEvent) {
    if (e.type === 'token' || e.type === 'thought') {
      const p = this.pending.get(threadId);
      if (p && p.type === e.type && p.ns.join('/') === e.ns.join('/') && p.task === e.task) {
        p.text += e.text;
      } else {
        this.flush(threadId);
        this.pending.set(threadId, { type: e.type, ns: e.ns, task: e.task, text: e.text });
      }

      return;
    }

    this.flush(threadId);
    this.insert(threadId, 'event', e);
    this.touch(threadId);
  }

  private flush(threadId: string) {
    const p = this.pending.get(threadId);
    if (!p) {
      return;
    }

    this.pending.delete(threadId);
    this.insert(threadId, 'event', { type: p.type, ns: p.ns, ...(p.task ? { task: p.task } : {}), text: p.text } satisfies AgentEvent);
  }

  flushAll() {
    for (const id of [...this.pending.keys()]) {
      this.flush(id);
    }
  }

  private insert(threadId: string, kind: string, payload: unknown): number {
    return Number(
      this.orm
        .insert(items)
        .values({ threadId, kind, json: JSON.stringify(payload), at: Date.now() })
        .run().lastInsertRowid
    );
  }

  load(threadId: string): ThreadItem[] {
    this.flush(threadId);
    const rows = this.orm
      .select({ kind: items.kind, json: items.json, at: items.at })
      .from(items)
      .where(eq(items.threadId, threadId))
      .orderBy(asc(items.id))
      .all();

    return rows.map((r) =>
      r.kind === 'user'
        ? {
            kind: 'user',
            text: JSON.parse(r.json).text,
            attachments: JSON.parse(r.json).attachments,
            ...(JSON.parse(r.json).quiet ? { quiet: true } : {}),
            ...(JSON.parse(r.json).replyTo ? { replyTo: JSON.parse(r.json).replyTo } : {}),
            at: r.at
          }
        : { kind: 'event', event: JSON.parse(r.json), at: r.at }
    );
  }

  close() {
    this.flushAll();
    this.db.close();
  }
}
