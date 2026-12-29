import { fenced } from './run-leases';
import { sql } from 'kysely';
import { provisionalTitle } from '@mempengy/shared/title';
import type { AgentEvent, ThreadMode } from '@mempengy/shared/events';
import type { Attachment } from '@mempengy/shared/attachments';
import type { ContentHit, ThreadItem } from '@mempengy/shared/ipc';
import { listedSql, userChatsOnlySql, type ThreadStore } from './db';
import type { AppDb, ThreadKind } from './domains';
import { buildSearchSnippet } from './storage';
import type { TurnRecord } from './snapshots';
import { ownedBySql, runUnscoped } from './ownership';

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
  /** Runs of tokens and of reasoning, joined here and saved as one item when something else follows. */
  private pending = new Map<string, { type: 'token' | 'thought'; ns: string[]; task?: string; text: string; startedAt: number }>();

  constructor(
    private readonly db: AppDb,
    private readonly threads: Pick<ThreadStore, 'setProvisionalTitle' | 'touch'>
  ) {}

  async appendUser(
    threadId: string,
    text: string,
    {
      attachments = [],
      checkpointId,
      quiet = false,
      replyTo,
      focusHatId
    }: { attachments?: Attachment[]; checkpointId?: string | null; quiet?: boolean; replyTo?: string; focusHatId?: string } = {}
  ): Promise<number> {
    await this.flush(threadId);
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

    const id = await this.insert(threadId, 'user', payload);
    // First message names the thread.
    await this.threads.setProvisionalTitle(threadId, provisionalTitle(text, attachments[0]?.name));
    await this.threads.touch(threadId);

    return id;
  }

  /**
   * Remember what the folder looked like when this message was sent (`start`) or when its turn ended (`end`). Kept on the
   * message itself, so a rewind or a fork takes them along with it.
   */
  async setTurnTrees(itemId: number, trees: Partial<TurnRecord>): Promise<void> {
    const saved = await this.userItem(itemId);
    if (!saved) {
      return;
    }

    const folders = { ...saved.turn?.folders };
    for (const [folder, tree] of Object.entries(trees.folders ?? {})) {
      folders[folder] = { ...folders[folder], ...tree };
    }

    saved.turn = {
      ...saved.turn,
      ...Object.fromEntries(Object.entries(trees).filter(([, value]) => value !== undefined)),
      ...(Object.keys(folders).length ? { folders } : {})
    };
    await this.db
      .updateTable('items')
      .set({ json: JSON.stringify(saved) })
      .where('id', '=', itemId)
      .execute();
  }

  /** What the folder looked like around one turn, or null when that message is gone. */
  async turnOf(itemId: number): Promise<TurnRecord | null> {
    const saved = await this.userItem(itemId);

    return saved && { ...saved.turn, start: saved.turn?.start ?? null, end: saved.turn?.end ?? null };
  }

  /** The user message saved as this item, or null when it is gone. */
  private async userItem(itemId: number): Promise<SavedUserMessage | null> {
    const row = await this.db.selectFrom('items').select('json').where('id', '=', itemId).where('kind', '=', 'user').executeTakeFirst();

    return row ? (JSON.parse(row.json) as SavedUserMessage) : null;
  }

  /** The newest user message of a chat, which a turn that outlived the app belongs to. */
  async latestUserItem(threadId: string): Promise<number | null> {
    const row = await this.db
      .selectFrom('items')
      .select('id')
      .where('thread_id', '=', threadId)
      .where('kind', '=', 'user')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst();

    return row?.id ?? null;
  }

  /** What the folder looked like around every turn from the given user message (0-based) on. */
  async turnsFrom(threadId: string, userIndex: number): Promise<(TurnRecord & { id: number })[]> {
    await this.flush(threadId);
    const rows = await this.db
      .selectFrom('items')
      .select(['id', 'json'])
      .where('thread_id', '=', threadId)
      .where('kind', '=', 'user')
      .orderBy('id', 'asc')
      .limit(10_000)
      .offset(Math.max(0, userIndex))
      .execute();

    return rows.map((row) => {
      const turn = (JSON.parse(row.json) as SavedUserMessage).turn;

      return { ...turn, id: row.id, start: turn?.start ?? null, end: turn?.end ?? null };
    });
  }

  /**
   * If the chat ends with one or more manual compactions (no user message, text or tool work after them),
   * returns the cut just before the earliest of them so a fork keeps the uncompacted conversation.
   */
  async trailingCompactionCut(threadId: string): Promise<{ beforeItemId: number; upToCheckpointId?: string | null } | null> {
    await this.flush(threadId);
    const rows = await this.db.selectFrom('items').select(['id', 'kind', 'json']).where('thread_id', '=', threadId).orderBy('id', 'desc').execute();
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
  private async userMessage(threadId: string, userIndex: number): Promise<{ id: number; saved: SavedUserMessage } | null> {
    if (userIndex < 0) {
      return null;
    }

    const row = await this.db
      .selectFrom('items')
      .select(['id', 'json'])
      .where('thread_id', '=', threadId)
      .where('kind', '=', 'user')
      .orderBy('id', 'asc')
      .limit(1)
      .offset(userIndex)
      .executeTakeFirst();

    return row ? { id: row.id, saved: JSON.parse(row.json) as SavedUserMessage } : null;
  }

  /** Locate the Nth user message row (0-based) for a thread. */
  async userRow(threadId: string, userIndex: number): Promise<{ id: number; text: string; attachments?: Attachment[]; checkpointId?: string | null } | null> {
    const message = await this.userMessage(threadId, userIndex);

    return message && { id: message.id, text: message.saved.text, attachments: message.saved.attachments, checkpointId: message.saved.checkpointId };
  }

  /** The expert the user was talking to once the Nth user message (0-based) was sent: null when that message went to nobody in particular, or there is no such message. */
  async focusAfter(threadId: string, userIndex: number): Promise<string | null> {
    return (await this.userMessage(threadId, userIndex))?.saved.focusHatId ?? null;
  }

  /** Delete the user message at `itemId` and every item after it in the thread. */
  async truncateFromItem(threadId: string, itemId: number): Promise<void> {
    this.pending.delete(threadId);
    await this.db.deleteFrom('items').where('thread_id', '=', threadId).where('id', '>=', itemId).execute();
    await this.threads.touch(threadId);
  }

  /** Whether a saved transcript contains this text (an id), so a fork can tell which huddles it still has. */
  async transcriptHas(threadId: string, text: string): Promise<boolean> {
    await this.flush(threadId);
    const row = await this.db
      .selectFrom('items')
      .select('id')
      .where('thread_id', '=', threadId)
      .where(this.db.primitives.substringContains(sql`json`, text))
      .limit(1)
      .executeTakeFirst();

    return Boolean(row);
  }

  /** Swaps ids in a copied transcript for the ids of their copies (a huddle's marker points at the huddle it opened). */
  async renameInTranscript(threadId: string, renames: Map<string, string>): Promise<void> {
    for (const [from, to] of renames) {
      await this.db
        .updateTable('items')
        .set({ json: sql`replace(json, ${from}, ${to})` })
        .where('thread_id', '=', threadId)
        .execute();
    }
  }

  async appendEvent(threadId: string, e: AgentEvent): Promise<void> {
    if (e.type === 'token' || e.type === 'thought') {
      const pending = this.pending.get(threadId);
      if (pending && pending.type === e.type && pending.ns.join('/') === e.ns.join('/') && pending.task === e.task) {
        pending.text += e.text;
      } else {
        await this.flush(threadId);
        this.pending.set(threadId, { type: e.type, ns: e.ns, task: e.task, text: e.text, startedAt: Date.now() });
      }

      return;
    }

    await this.flush(threadId);
    await this.insert(threadId, 'event', e);
    await this.threads.touch(threadId);
  }

  async load(threadId: string): Promise<ThreadItem[]> {
    await this.flush(threadId);
    const rows = await this.db.selectFrom('items').select(['kind', 'json', 'at']).where('thread_id', '=', threadId).orderBy('id', 'asc').execute();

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
  async orphanedRuns(): Promise<string[]> {
    const eventType = this.db.primitives.jsonExtract(sql`i.json`, 'type');
    const result = await sql<{ thread_id: string }>`
      SELECT t.id AS thread_id FROM threads t
      WHERE ${ownedBySql('t')} AND (
        SELECT ${eventType} FROM items i
        WHERE i.thread_id = t.id AND i.kind = 'event'
          AND ${eventType} IN ('run_start', 'run_end')
        ORDER BY i.id DESC LIMIT 1
      ) = 'run_start'`.execute(this.db);

    return result.rows.map((row) => row.thread_id);
  }

  private async searchItems(query: string, filters: ReturnType<typeof sql>[], limit: number): Promise<ScopedContentHit[]> {
    const messageText = this.db.primitives.jsonExtract(sql`i.json`, 'text');
    const eventType = this.db.primitives.jsonExtract(sql`i.json`, 'type');
    const namespace = this.db.primitives.jsonExtract(sql`i.json`, 'ns');
    const match = this.db.primitives.fullTextMatch({ indexName: 'items_fts', tableAlias: 'i', columns: [sql<string>`coalesce(${messageText}, '')`] }, query);
    if (!match) {
      return [];
    }

    const where = sql.join([ownedBySql('t'), match, ...filters], sql` AND `);
    const result = await sql<ScopedContentHit>`
      SELECT t.id AS ${sql.id('threadId')}, t.title, t.kind, t.mode, t.updated_at AS ${sql.id('updatedAt')}, coalesce(${messageText}, '') AS snippet
      FROM items i JOIN threads t ON t.id = i.thread_id
      WHERE (i.kind = 'user' OR (i.kind = 'event' AND ${eventType} = 'token' AND ${namespace} = '[]'))
        AND ${where}
      ORDER BY i.id DESC LIMIT ${limit * 5}`.execute(this.db);

    const seen = new Set<string>();

    return result.rows
      .filter((row) => !seen.has(row.threadId) && !!seen.add(row.threadId))
      .slice(0, limit)
      .map((row) => ({ ...row, snippet: buildSearchSnippet(row.snippet, query) }));
  }

  /** Chats whose messages match `query`, best first, one hit per chat. Words match by prefix, so results follow the typing. */
  async search(query: string, limit = 20): Promise<ContentHit[]> {
    await this.flushAll();
    const rows = await this.searchItems(query, [listedSql('t.kind')], limit);

    return rows.map(({ threadId, snippet }) => ({ threadId, snippet }));
  }

  /** Searches chat transcripts with optional scope filters for project, workspace, parent thread, or a single thread. */
  async searchScoped(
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
  ): Promise<ScopedContentHit[]> {
    await this.flushAll();
    const conditions = [];
    if (threadId) {
      conditions.push(sql`t.id = ${threadId}`);
    } else if (parentThreadId) {
      conditions.push(sql`t.parent_thread_id = ${parentThreadId}`);
    } else {
      if (projectId) {
        conditions.push(sql`t.project_id = ${projectId}`);
      } else if (workspaceId) {
        conditions.push(sql`t.workspace_id = ${workspaceId}`);
      }

      if (!includeInternal) {
        conditions.push(userChatsOnlySql('t.kind'));
      }
    }

    return this.searchItems(query, conditions, limit);
  }

  /** Whether any saved transcript still refers to this shown item. */
  async mentions(shownId: string): Promise<boolean> {
    const row = await this.db.selectFrom('items').select('id').where('json', 'like', `%${shownId}%`).limit(1).executeTakeFirst();

    return Boolean(row);
  }

  /** Copies what was said in one chat into another: all of it, or what came before the item `beforeItemId`. */
  async copy(fromThreadId: string, toThreadId: string, beforeItemId?: number): Promise<void> {
    await this.flush(fromThreadId);
    let query = this.db.selectFrom('items').select(['kind', 'json', 'at']).where('thread_id', '=', fromThreadId);
    if (beforeItemId !== undefined) {
      query = query.where('id', '<', beforeItemId);
    }

    const copied = await query.orderBy('id', 'asc').execute();
    await this.db.transaction().execute(async (tx) => {
      for (let i = 0; i < copied.length; i += 500) {
        const chunk = copied.slice(i, i + 500).map((item) => ({ thread_id: toThreadId, kind: item.kind, json: item.json, at: item.at }));
        await tx.insertInto('items').values(chunk).execute();
      }
    });
  }

  /** The chat is being deleted: what was still waiting to be saved for it is not. */
  forget(threadId: string) {
    this.pending.delete(threadId);
  }

  private async flush(threadId: string): Promise<void> {
    const pending = this.pending.get(threadId);
    if (!pending) {
      return;
    }

    this.pending.delete(threadId);
    const { startedAt, ...event } = pending;
    await this.insert(threadId, 'event', event satisfies AgentEvent, startedAt);
  }

  async flushAll(): Promise<void> {
    for (const id of [...this.pending.keys()]) {
      // What waits belongs to the chats it was said in, not to whoever asks for it to be saved: shutdown, say, is nobody.
      await runUnscoped(() => this.flush(id));
    }
  }

  private async insert(threadId: string, kind: string, payload: unknown, at = Date.now()): Promise<number> {
    // A run that lost the chat to another server writes nothing more to its transcript.
    return fenced(this.db, threadId, (tx) =>
      this.db.primitives.insertReturningId(tx, tx.insertInto('items').values({ thread_id: threadId, kind, json: JSON.stringify(payload), at }))
    );
  }
}
