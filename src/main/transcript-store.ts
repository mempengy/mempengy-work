import type { DatabaseSync } from 'node:sqlite';
import { provisionalTitle } from '../shared/title';
import type { AgentEvent, ThreadMode } from '../shared/events';
import type { Attachment } from '../shared/attachments';
import type { ContentHit, ThreadItem } from '../shared/ipc';
import { HIT_END, HIT_START } from '../shared/search';
import { and, asc, desc, eq, gte, like, lt, sql } from 'drizzle-orm';
import { listed, userChatsOnly, type ThreadStore } from './db';
import { toMatch } from './fts';
import { orm } from './migrations';
import { items, type ThreadKind } from './schema';
import type { TurnRecord } from './snapshots';

/** What is kept of a message the user sent. */
interface SavedUserMessage {
  text: string;
  attachments?: Attachment[];
  checkpointId?: string | null;
  quiet?: boolean;
  replyTo?: string;
  focusHatId?: string;
  /** What the folder looked like around the turn this message started. */
  turn?: Partial<TurnRecord>;
}

export interface ScopedContentHit extends ContentHit {
  title: string;
  kind: ThreadKind | null;
  mode: ThreadMode;
  updatedAt: number;
}

/** What was said in each chat, user messages and agent events in order: appending, reading back, searching, and cutting or copying at an earlier message. */
export class TranscriptStore {
  private orm;

  /** Runs of tokens and of reasoning, joined here and saved as one item when something else follows. */
  private pending = new Map<string, { type: 'token' | 'thought'; ns: string[]; task?: string; text: string; startedAt: number }>();

  constructor(
    db: DatabaseSync,
    private threads: Pick<ThreadStore, 'setProvisionalTitle' | 'touch'>
  ) {
    this.orm = orm(db);
  }

  appendUser(
    threadId: string,
    text: string,
    {
      attachments = [],
      checkpointId,
      quiet = false,
      replyTo,
      focusHatId
    }: { attachments?: Attachment[]; checkpointId?: string | null; quiet?: boolean; replyTo?: string; focusHatId?: string } = {}
  ) {
    this.flush(threadId);
    const payload: SavedUserMessage = { text };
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
    this.threads.setProvisionalTitle(threadId, provisionalTitle(text, attachments[0]?.name));
    this.threads.touch(threadId);

    return id;
  }

  /**
   * Remember what the folder looked like when this message was sent (`start`) or when its turn ended (`end`). Kept on the
   * message itself, so a rewind or a fork takes them along with it.
   */
  setTurnTrees(itemId: number, trees: Partial<TurnRecord>) {
    const j = this.userItem(itemId);
    if (!j) {
      return;
    }

    const folders = { ...j.turn?.folders };
    for (const [folder, tree] of Object.entries(trees.folders ?? {})) {
      folders[folder] = { ...folders[folder], ...tree };
    }

    j.turn = {
      ...j.turn,
      ...Object.fromEntries(Object.entries(trees).filter(([, value]) => value !== undefined)),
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
    const saved = this.userItem(itemId);

    return saved && { ...saved.turn, start: saved.turn?.start ?? null, end: saved.turn?.end ?? null };
  }

  /** The user message saved as this item, or null when it is gone. */
  private userItem(itemId: number): SavedUserMessage | null {
    const row = this.orm
      .select({ json: items.json })
      .from(items)
      .where(and(eq(items.id, itemId), eq(items.kind, 'user')))
      .get();

    return row ? (JSON.parse(row.json) as SavedUserMessage) : null;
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

    return rows.map((row) => {
      const turn = (JSON.parse(row.json) as SavedUserMessage).turn;

      return { ...turn, id: row.id, start: turn?.start ?? null, end: turn?.end ?? null };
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
    for (const row of rows) {
      if (row.kind !== 'event') {
        break;
      }

      const ev = JSON.parse(row.json) as { type?: string; checkpointId?: string | null };
      if (ev.type === 'run_end') {
        continue;
      }

      if (ev.type === 'compacted') {
        cut = { beforeItemId: row.id, upToCheckpointId: ev.checkpointId };
        inCompactRun = true;
        continue;
      }

      if ((ev.type === 'thought' || ev.type === 'thought_end') && inCompactRun) {
        continue;
      }

      if (ev.type === 'run_start' && inCompactRun && cut) {
        cut.beforeItemId = row.id;
        inCompactRun = false;
        continue;
      }

      break;
    }

    return cut;
  }

  /** The Nth user message (0-based) of a chat, as saved. */
  private userMessage(threadId: string, userIndex: number): { id: number; saved: SavedUserMessage } | null {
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

    return row ? { id: row.id, saved: JSON.parse(row.json) as SavedUserMessage } : null;
  }

  /** Locate the Nth user message row (0-based) for a thread. */
  userRow(threadId: string, userIndex: number): { id: number; text: string; attachments?: Attachment[]; checkpointId?: string | null } | null {
    const message = this.userMessage(threadId, userIndex);

    return message && { id: message.id, text: message.saved.text, attachments: message.saved.attachments, checkpointId: message.saved.checkpointId };
  }

  /** The expert the user was talking to once the Nth user message (0-based) was sent: null when that message went to nobody in particular, or there is no such message. */
  focusAfter(threadId: string, userIndex: number): string | null {
    return this.userMessage(threadId, userIndex)?.saved.focusHatId ?? null;
  }

  /** Delete the user message at `itemId` and every item after it in the thread. */
  truncateFromItem(threadId: string, itemId: number) {
    this.pending.delete(threadId);
    this.orm
      .delete(items)
      .where(and(eq(items.threadId, threadId), gte(items.id, itemId)))
      .run();
    this.threads.touch(threadId);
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

  appendEvent(threadId: string, e: AgentEvent) {
    if (e.type === 'token' || e.type === 'thought') {
      const pending = this.pending.get(threadId);
      if (pending && pending.type === e.type && pending.ns.join('/') === e.ns.join('/') && pending.task === e.task) {
        pending.text += e.text;
      } else {
        this.flush(threadId);
        this.pending.set(threadId, { type: e.type, ns: e.ns, task: e.task, text: e.text, startedAt: Date.now() });
      }

      return;
    }

    this.flush(threadId);
    this.insert(threadId, 'event', e);
    this.threads.touch(threadId);
  }

  load(threadId: string): ThreadItem[] {
    this.flush(threadId);
    const rows = this.orm
      .select({ kind: items.kind, json: items.json, at: items.at })
      .from(items)
      .where(eq(items.threadId, threadId))
      .orderBy(asc(items.id))
      .all();

    return rows.map((row) => {
      if (row.kind !== 'user') {
        return { kind: 'event', event: JSON.parse(row.json) as AgentEvent, at: row.at };
      }

      const { text, attachments, quiet, replyTo } = JSON.parse(row.json) as SavedUserMessage;

      return { kind: 'user', text, attachments, ...(quiet ? { quiet: true } : {}), ...(replyTo ? { replyTo } : {}), at: row.at };
    });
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

    return rows.map((row) => row.thread_id);
  }

  /** Chats whose messages match `query`, best first, one hit per chat. Words match by prefix, so results follow the typing. */
  search(query: string, limit = 20): ContentHit[] {
    const match = toMatch(query);
    if (!match) {
      return [];
    }

    this.flushAll();
    // items_fts is a virtual table that the schema does not describe, so this one stays SQL.
    const rows = this.orm.all<ContentHit>(sql`
      SELECT f.thread_id AS threadId, snippet(items_fts, 0, ${HIT_START}, ${HIT_END}, '…', 14) AS snippet
      FROM items_fts f JOIN threads t ON t.id = f.thread_id
      WHERE items_fts MATCH ${match} AND ${listed(sql`t.kind`)}
      ORDER BY rank LIMIT ${limit * 5}`);
    const seen = new Set<string>();

    return rows.filter((row) => !seen.has(row.threadId) && !!seen.add(row.threadId)).slice(0, limit);
  }

  /** Searches chat transcripts with optional scope filters for project, workspace, parent thread, or a single thread. */
  searchScoped(
    query: string,
    {
      projectId,
      workspaceId,
      parentThreadId,
      threadId,
      includeInternal = false,
      limit = 10
    }: {
      projectId?: string | null;
      workspaceId?: string | null;
      parentThreadId?: string | null;
      threadId?: string | null;
      includeInternal?: boolean;
      limit?: number;
    } = {}
  ): ScopedContentHit[] {
    const match = toMatch(query);
    if (!match) {
      return [];
    }

    this.flushAll();
    const conditions = [sql`items_fts MATCH ${match}`];
    if (threadId) {
      conditions.push(sql`f.thread_id = ${threadId}`);
    } else if (parentThreadId) {
      conditions.push(
        sql`(t.parent_thread_id = ${parentThreadId} OR EXISTS (SELECT 1 FROM workers w WHERE w.thread_id = t.id AND w.parent_thread_id = ${parentThreadId}) OR EXISTS (SELECT 1 FROM huddle_members hm JOIN huddles h ON h.id = hm.huddle_id WHERE hm.thread_id = t.id AND h.thread_id = ${parentThreadId}))`
      );
    } else {
      if (projectId) {
        conditions.push(sql`t.project_id = ${projectId}`);
      } else if (workspaceId) {
        conditions.push(sql`t.workspace_id = ${workspaceId}`);
      }

      if (!includeInternal) {
        conditions.push(userChatsOnly(sql`t.kind`));
      }
    }

    const where = sql.join(conditions, sql` AND `);
    const rows = this.orm.all<ScopedContentHit>(sql`
      SELECT f.thread_id AS threadId, t.title AS title, t.kind AS kind, t.mode AS mode, t.updated_at AS updatedAt,
             snippet(items_fts, 0, ${HIT_START}, ${HIT_END}, '…', 14) AS snippet
      FROM items_fts f JOIN threads t ON t.id = f.thread_id
      WHERE ${where}
      ORDER BY rank LIMIT ${limit * 5}`);
    const seen = new Set<string>();

    return rows.filter((row) => !seen.has(row.threadId) && !!seen.add(row.threadId)).slice(0, limit);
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

  /** Copies what was said in one chat into another: all of it, or what came before the item `beforeItemId`. */
  copy(fromThreadId: string, toThreadId: string, beforeItemId?: number) {
    this.flush(fromThreadId);
    const isFromSource = eq(items.threadId, fromThreadId);
    const copied = this.orm
      .select({ kind: items.kind, json: items.json, at: items.at })
      .from(items)
      .where(beforeItemId === undefined ? isFromSource : and(isFromSource, lt(items.id, beforeItemId)))
      .orderBy(asc(items.id))
      .all();
    this.orm.transaction((tx) => {
      // In batches, to stay under SQLite's limit on bound values per statement.
      for (let i = 0; i < copied.length; i += 500) {
        tx.insert(items)
          .values(copied.slice(i, i + 500).map((item) => ({ ...item, threadId: toThreadId })))
          .run();
      }
    });
  }

  /** The chat is being deleted: what was still waiting to be saved for it is not. */
  forget(threadId: string) {
    this.pending.delete(threadId);
  }

  private flush(threadId: string) {
    const pending = this.pending.get(threadId);
    if (!pending) {
      return;
    }

    this.pending.delete(threadId);
    const { startedAt, ...event } = pending;
    // Saved as of its first piece, as the live chat has it, so a thought is as long after a reload as it was live.
    this.insert(threadId, 'event', event satisfies AgentEvent, startedAt);
  }

  flushAll() {
    [...this.pending.keys()].forEach((id) => this.flush(id));
  }

  private insert(threadId: string, kind: string, payload: unknown, at = Date.now()): number {
    return Number(
      this.orm
        .insert(items)
        .values({ threadId, kind, json: JSON.stringify(payload), at })
        .run().lastInsertRowid
    );
  }
}
