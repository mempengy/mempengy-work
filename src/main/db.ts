import type { PermissionMode } from '../shared/events';
import type { Queue } from '../shared/queue';
import { HIT_END, HIT_START } from '../shared/search';
import type { ContentHit, SideChatInfo, SideChatSource, ThreadRow } from '../shared/ipc';
import { and, asc, desc, eq, like, isNotNull, lt, notExists, sql } from 'drizzle-orm';
import { ownerChatOf } from './chat-owner';
import { items, sideChats, threadMeta, threads } from './schema';
import { copy } from '../themes/active';
import { ThreadTranscript } from './db-transcript';
import { threadRow, listed } from './db-base';

/** Threads and their transcript. Transcript = user messages + agent events, in order. */
export class ThreadStore extends ThreadTranscript {
  /**
   * Chats whose log says a run started and never ended: the app quit or crashed mid-run. A run that stopped to ask the user
   * ends with `run_end` too (reason "interrupted"), so those are not listed.
   */
  orphanedRuns(): string[] {
    const rows = this.orm.all<{ thread_id: string }>(sql`
      SELECT thread_id FROM items i
      WHERE kind = 'event' AND json_extract(json, '$.type') = 'run_start'
        AND id = (SELECT MAX(j.id) FROM items j WHERE j.thread_id = i.thread_id AND j.kind = 'event' AND json_extract(j.json, '$.type') IN ('run_start', 'run_end'))`);

    return rows.map((row) => row.thread_id);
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
      .map((row) => row.id);
  }

  /** Chats whose messages match `query`, best first, one hit per chat. Words match by prefix, so results follow the typing. */
  search(query: string, limit = 20): ContentHit[] {
    const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!words.length) {
      return [];
    }

    this.flushAll();
    const match = words.map((word, i) => `"${word}"${i === words.length - 1 ? '*' : ''}`).join(' ');
    // items_fts is a virtual table that the schema does not describe, so this one stays SQL.
    const rows = this.orm.all<ContentHit>(sql`
      SELECT f.thread_id AS threadId, snippet(items_fts, 0, ${HIT_START}, ${HIT_END}, '…', 14) AS snippet
      FROM items_fts f JOIN threads t ON t.id = f.thread_id
      WHERE items_fts MATCH ${match} AND ${listed(sql`t.id`)}
      ORDER BY rank LIMIT ${limit * 5}`);
    const seen = new Set<string>();

    return rows.filter((row) => !seen.has(row.threadId) && !!seen.add(row.threadId)).slice(0, limit);
  }

  /** Side chats and huddle members have their own transcript and checkpoints, but share the resources of the chat they belong to. */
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

  setHuddleMode(id: string, on: boolean) {
    this.orm.update(threads).set({ huddle: on }).where(eq(threads.id, id)).run();
  }

  setPermission(id: string, permission: PermissionMode) {
    this.orm.update(threads).set({ permission }).where(eq(threads.id, id)).run();
  }

  setModel(id: string, model: string) {
    this.orm.update(threads).set({ model }).where(eq(threads.id, id)).run();
  }

  /** Set a generated title, but only while the thread still has its provisional one. */
  setGeneratedTitle(id: string, title: string): boolean {
    if (!this.untitled(id)) {
      return false;
    }

    this.rename(id, title);

    return true;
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

  /**
   * Create a new thread containing a copy of `sourceId`'s transcript (either strictly before `beforeItemId`,
   * or the entire transcript when `beforeItemId` is omitted).
   */
  clone(
    sourceId: string,
    {
      beforeItemId,
      title,
      copyTranscript = true,
      parentId = sourceId
    }: { beforeItemId?: number; title?: string; copyTranscript?: boolean; parentId?: string } = {}
  ): ThreadRow {
    this.flush(sourceId);
    const src = this.get(sourceId);
    if (!src) {
      throw new Error(copy.system.chats.conversationNotFound);
    }

    const forkTitle = title ?? (src.title.endsWith(' (fork)') ? src.title : copy.system.chats.forkTitle(src.title));
    const row = this.create(src.workspace, src.model, {
      title: forkTitle,
      projectId: src.projectId,
      parentId,
      workspaceId: src.workspaceId,
      mode: src.mode,
      permission: src.permission
    });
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
}
