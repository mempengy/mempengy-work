// What was said in each chat, in the database.
import { sql } from 'kysely';
import type { Attachment } from '@mempengy/shared/attachments';
import type { AgentEvent } from '@mempengy/shared/events';
import type { ContentHit, ThreadItem } from '@mempengy/shared/ipc';
import type { AppDb } from '../../domains';
import { copy } from '@mempengy/themes/active';
import { ownedBySql } from '../../ownership';
import { fenced } from '../../run-leases';
import { buildSearchSnippet } from '../../storage';
import type { TurnRecord } from '../../snapshots';
import { listedSql, userChatsOnlySql } from './chat-kinds';
import type { NewTranscriptItem, SavedUserMessage, ScopedContentHit, TranscriptData, TranscriptSearch } from '../types';

export class DatabaseTranscripts implements TranscriptData {
  /** `onRetitled` is told of a chat that was given its first name by what was saved in it. */
  constructor(
    private readonly db: AppDb,
    private readonly onRetitled: (threadId: string) => Promise<unknown>
  ) {}

  /**
   * An item hangs on a chat and has no owner of its own, so the chat is looked up first: that read is narrowed to the caller, and
   * nobody can write into another user's chat by naming it.
   */
  private async assertOwnChat(executor: Pick<AppDb, 'selectFrom'>, threadId: string): Promise<void> {
    const chat = await executor.selectFrom('threads').select('id').where('id', '=', threadId).executeTakeFirst();
    if (!chat) {
      throw new Error('Chat not found');
    }
  }

  async append(threadId: string, { kind, json, at, isActivity, provisionalTitle }: NewTranscriptItem): Promise<number> {
    let isRetitled = false;
    // A run that lost the chat to another server writes nothing more to its transcript.
    const itemId = await fenced(this.db, threadId, async (tx) => {
      await this.assertOwnChat(tx, threadId);
      const id = await this.db.primitives.insertReturningId(tx, tx.insertInto('items').values({ thread_id: threadId, kind, json, at }));
      if (isActivity) {
        await this.touch(tx, threadId);
      }

      if (provisionalTitle) {
        const title = provisionalTitle.trim() || copy.system.artifacts.untitled;
        const result = await tx
          .updateTable('threads')
          .set({ title, title_source: 'provisional' })
          .where('id', '=', threadId)
          .where('title_source', '=', 'default')
          .executeTakeFirst();
        isRetitled = Number(result.numUpdatedRows) > 0;
      }

      return id;
    });
    if (isRetitled) {
      await this.onRetitled(threadId);
    }

    return itemId;
  }

  private async touch(executor: Pick<AppDb, 'updateTable'>, threadId: string): Promise<void> {
    await executor.updateTable('threads').set({ updated_at: Date.now() }).where('id', '=', threadId).execute();
  }

  async setTurnTrees(itemId: number, trees: Partial<TurnRecord>): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      const row = await tx.selectFrom('items').select('json').where('id', '=', itemId).where('kind', '=', 'user').executeTakeFirst();
      if (!row) {
        return;
      }

      const saved = JSON.parse(row.json) as SavedUserMessage;
      const folders = { ...saved.turn?.folders };
      for (const [folder, tree] of Object.entries(trees.folders ?? {})) {
        folders[folder] = { ...folders[folder], ...tree };
      }

      saved.turn = {
        ...saved.turn,
        ...Object.fromEntries(Object.entries(trees).filter(([, value]) => value !== undefined)),
        ...(Object.keys(folders).length ? { folders } : {})
      };
      await tx
        .updateTable('items')
        .set({ json: JSON.stringify(saved) })
        .where('id', '=', itemId)
        .execute();
    });
  }

  async turnOf(itemId: number): Promise<TurnRecord | null> {
    const saved = await this.userItem(itemId);

    return saved && { ...saved.turn, start: saved.turn?.start ?? null, end: saved.turn?.end ?? null };
  }

  /** The user message saved as this item, or null when it is gone. */
  private async userItem(itemId: number): Promise<SavedUserMessage | null> {
    const row = await this.db.selectFrom('items').select('json').where('id', '=', itemId).where('kind', '=', 'user').executeTakeFirst();

    return row ? (JSON.parse(row.json) as SavedUserMessage) : null;
  }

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

  async turnsFrom(threadId: string, userIndex: number): Promise<(TurnRecord & { id: number })[]> {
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
    const rows = await this.db.selectFrom('items').select(['id', 'kind', 'json']).where('thread_id', '=', threadId).orderBy('id', 'desc').execute();
    let cut: { beforeItemId: number; upToCheckpointId?: string | null } | null = null;
    let inCompactRun = false;
    for (const row of rows) {
      if (row.kind !== 'event') {
        break;
      }

      const event = JSON.parse(row.json) as { type?: string; checkpointId?: string | null };
      if (event.type === 'run_end') {
        continue;
      }

      if (event.type === 'compacted') {
        cut = { beforeItemId: row.id, upToCheckpointId: event.checkpointId };
        inCompactRun = true;
        continue;
      }

      if ((event.type === 'thought' || event.type === 'thought_end') && inCompactRun) {
        continue;
      }

      if (event.type === 'run_start' && inCompactRun && cut) {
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

  async userRow(threadId: string, userIndex: number): Promise<{ id: number; text: string; attachments?: Attachment[]; checkpointId?: string | null } | null> {
    const message = await this.userMessage(threadId, userIndex);

    return message && { id: message.id, text: message.saved.text, attachments: message.saved.attachments, checkpointId: message.saved.checkpointId };
  }

  async focusAfter(threadId: string, userIndex: number): Promise<string | null> {
    const message = await this.userMessage(threadId, userIndex);

    return message?.saved.focusHatId ?? null;
  }

  async truncateFromItem(threadId: string, itemId: number): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      await tx.deleteFrom('items').where('thread_id', '=', threadId).where('id', '>=', itemId).execute();
      await this.touch(tx, threadId);
    });
  }

  async has(threadId: string, text: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('items')
      .select('id')
      .where('thread_id', '=', threadId)
      .where(this.db.primitives.substringContains(sql`json`, text))
      .limit(1)
      .executeTakeFirst();

    return Boolean(row);
  }

  async rename(threadId: string, renames: [string, string][]): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      for (const [from, to] of renames) {
        await tx
          .updateTable('items')
          .set({ json: sql`replace(json, ${from}, ${to})` })
          .where('thread_id', '=', threadId)
          .execute();
      }
    });
  }

  async load(threadId: string): Promise<ThreadItem[]> {
    const rows = await this.db.selectFrom('items').select(['kind', 'json', 'at']).where('thread_id', '=', threadId).orderBy('id', 'asc').execute();

    return rows.map((row) => {
      if (row.kind !== 'user') {
        return { kind: 'event', event: JSON.parse(row.json) as AgentEvent, at: row.at };
      }

      const { text, attachments, quiet, replyTo } = JSON.parse(row.json) as SavedUserMessage;

      return { kind: 'user', text, attachments, ...(quiet ? { quiet: true } : {}), ...(replyTo ? { replyTo } : {}), at: row.at };
    });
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

  async search(query: string, limit: number): Promise<ContentHit[]> {
    const rows = await this.searchItems(query, [listedSql('t.kind')], limit);

    return rows.map(({ threadId, snippet }) => ({ threadId, snippet }));
  }

  async searchScoped(
    query: string,
    { projectId, workspaceId, parentThreadId, threadId, includeInternal, limit }: TranscriptSearch
  ): Promise<ScopedContentHit[]> {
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

    return this.searchItems(query, conditions, limit ?? 10);
  }

  async mentions(shownId: string): Promise<boolean> {
    const row = await this.db.selectFrom('items').select('id').where('json', 'like', `%${shownId}%`).limit(1).executeTakeFirst();

    return Boolean(row);
  }

  async copy(fromThreadId: string, toThreadId: string, beforeItemId?: number): Promise<void> {
    let query = this.db.selectFrom('items').select(['kind', 'json', 'at']).where('thread_id', '=', fromThreadId);
    if (beforeItemId !== undefined) {
      query = query.where('id', '<', beforeItemId);
    }

    const copied = await query.orderBy('id', 'asc').execute();
    await this.db.transaction().execute(async (tx) => {
      await this.assertOwnChat(tx, toThreadId);
      for (let i = 0; i < copied.length; i += 500) {
        const chunk = copied.slice(i, i + 500).map((item) => ({ thread_id: toThreadId, kind: item.kind, json: item.json, at: item.at }));
        await tx.insertInto('items').values(chunk).execute();
      }
    });
  }
}
