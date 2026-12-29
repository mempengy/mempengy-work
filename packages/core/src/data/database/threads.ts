// The chats, in the database.
import { randomUUID } from 'node:crypto';
import { sql, type Selectable } from 'kysely';
import type { PermissionMode, ThreadMode } from '@mempengy/shared/events';
import type { SideChatSource } from '@mempengy/shared/ipc';
import { afterCommit } from '../../storage/transactions';
import type { Queue } from '@mempengy/shared/queue';
import { kindsWith } from '@mempengy/shared/thread-kinds';
import { copy } from '@mempengy/themes/active';
import { Synced, type Cluster } from '../../cluster';
import type { AppDb, ThreadKind, ThreadsTable, TitleSource } from '../../domains';
import { runUnscoped } from '../../ownership';
import { OWNED_KINDS } from '../../chat-owner';
import { ownerChatOf } from './chat-owner';
import { listedSql, userChatsOnlySql } from './chat-kinds';
import { deleteChat, forkChat, rewindChat } from './chat-cuts';
import { modesByChat, readChats, SUMMARY_COLUMNS, toChatRecord, toSummaryRow } from './chat-records';
import type {
  ChatChange,
  ChatCut,
  ChatFork,
  ForkedChat,
  ChatNotices,
  ChatRecord,
  ChatScopeFilter,
  ChatSummaryRow,
  ContextUsage,
  NewChat,
  ThreadData
} from '../types';

/** The kinds that follow the sandbox choice of the chat that started them, until they make one. */
const sandboxHeirs = (): readonly ThreadKind[] => kindsWith('inheritsSandbox');

export class DatabaseThreads implements ThreadData, ChatNotices {
  private readonly listeners = new Set<(change: ChatChange) => void>();
  private synced?: Synced;

  constructor(private readonly db: AppDb) {}

  subscribe(listener: (change: ChatChange) => void): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  /** Tells the other servers on this database of changes made here, and the listeners here of those made there. */
  joinCluster(cluster: Cluster): void {
    const synced = new Synced(cluster, 'threads');
    this.synced = synced;
    // What another server changed may be anyone's: the notice says only which chat to read again.
    synced.listen(async (id) => {
      await runUnscoped(() => this.notify(id as string));
    });
  }

  /** A chat changed: everyone who keeps a copy of it is told what it is now. Returns that. */
  async changed(id: string): Promise<ChatRecord | null> {
    const chat = await this.notify(id);
    // Another server reads the chat when it hears of it, so it hears once the change can be read.
    afterCommit(() => this.synced?.announce(id));

    return chat;
  }

  private async notify(id: string): Promise<ChatRecord | null> {
    const chat = await this.get(id);
    afterCommit(() => {
      for (const listener of this.listeners) {
        listener({ id, chat });
      }
    });

    return chat;
  }

  private async records(rows: Selectable<ThreadsTable>[]): Promise<ChatRecord[]> {
    const modes = await modesByChat(
      this.db,
      rows.map((row) => row.id)
    );

    return rows.map((row) => toChatRecord(row, modes.get(row.id) ?? []));
  }

  async get(id: string): Promise<ChatRecord | null> {
    const row = await this.db.selectFrom('threads').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) {
      return null;
    }

    const [record] = await this.records([row]);

    return record;
  }

  /**
   * A record that hangs on a chat has no say in whose it is, so the chat is looked up first: that read is narrowed to the caller, and
   * nobody can write into another user's chat by naming it.
   */
  private async assertOwnChat(id: string): Promise<void> {
    const chat = await this.db.selectFrom('threads').select('id').where('id', '=', id).executeTakeFirst();
    if (!chat) {
      throw new Error(copy.system.chats.conversationNotFound);
    }
  }

  async create(chat: NewChat): Promise<ChatRecord> {
    if (chat.parentId) {
      await this.assertOwnChat(chat.parentId);
    }

    const now = Date.now();
    const id = randomUUID();
    await this.db
      .insertInto('threads')
      .values({
        id,
        title: chat.title,
        title_source: chat.titleSource,
        kind: 'chat',
        workspace: chat.workspace,
        workspace_id: chat.workspaceId,
        project_id: chat.projectId,
        parent_thread_id: chat.parentId,
        model: chat.model,
        mode: chat.mode,
        permission: chat.permission,
        sandbox: chat.sandbox === null ? null : Number(chat.sandbox),
        created_at: now,
        updated_at: now
      })
      .execute();

    return (await this.changed(id))!;
  }

  private listed() {
    return this.db.selectFrom('threads').selectAll().where(listedSql('kind')).orderBy('updated_at', 'desc').orderBy('created_at', 'desc').orderBy('id', 'desc');
  }

  directory(): Promise<ChatRecord[]> {
    return readChats(this.db);
  }

  async list(): Promise<ChatRecord[]> {
    return this.records(await this.listed().execute());
  }

  /** Sidebar pages use the same stable ordering and visibility rules as the full list. */
  async page(offset: number, size: number): Promise<{ rows: ChatRecord[]; more: boolean }> {
    const limit = Math.min(500, Math.max(1, Math.trunc(size)));
    const rows = await this.listed()
      .limit(limit + 1)
      .offset(Math.max(0, Math.trunc(offset)))
      .execute();

    return { rows: await this.records(rows.slice(0, limit)), more: rows.length > limit };
  }

  async searchTitles(query: string, mode: ThreadMode): Promise<ChatRecord[]> {
    const match = this.db.primitives.fullTextMatch({ indexName: 'thread_titles_fts', tableAlias: 'threads', columns: [sql<string>`threads.title`] }, query, {
      prefixAll: true
    });
    if (!match) {
      return [];
    }

    return this.records(await this.listed().where('mode', '=', mode).where(match).limit(8).execute());
  }

  async summary(id: string): Promise<ChatSummaryRow | null> {
    const row = await this.db.selectFrom('threads').select(SUMMARY_COLUMNS).where('id', '=', id).executeTakeFirst();

    return row ? toSummaryRow(row) : null;
  }

  async listScoped({ projectId, workspaceId, parentThreadId, includeInternal = false, limit = 50 }: ChatScopeFilter): Promise<ChatSummaryRow[]> {
    let query = this.db.selectFrom('threads').select(SUMMARY_COLUMNS);
    if (parentThreadId !== undefined && parentThreadId !== null) {
      query = query.where('parent_thread_id', '=', parentThreadId);
    } else {
      if (projectId) {
        query = query.where('project_id', '=', projectId);
      } else if (workspaceId) {
        query = query.where('workspace_id', '=', workspaceId);
      }

      if (!includeInternal) {
        query = query.where(userChatsOnlySql('kind'));
      }
    }

    const rows = await query.orderBy('updated_at', 'desc').orderBy('created_at', 'desc').orderBy('id', 'desc').limit(limit).execute();

    return rows.map(toSummaryRow);
  }

  async sideChats(parentId: string): Promise<{ thread: ChatRecord; source: SideChatSource }[]> {
    const rows = await this.db
      .selectFrom('side_chats')
      .innerJoin('threads', 'threads.id', 'side_chats.thread_id')
      .selectAll('threads')
      .select(['side_chats.source_type', 'side_chats.source_label', 'side_chats.quote'])
      .where('threads.parent_thread_id', '=', parentId)
      .orderBy('threads.updated_at', 'desc')
      .orderBy('threads.created_at', 'desc')
      .orderBy('threads.id', 'desc')
      .execute();
    const modes = await modesByChat(
      this.db,
      rows.map((row) => row.id)
    );

    return rows.map((row) => ({
      thread: toChatRecord(row, modes.get(row.id) ?? []),
      source: { type: row.source_type as SideChatSource['type'], label: row.source_label, quote: row.quote }
    }));
  }

  async orphanedAgentChats(): Promise<string[]> {
    const rows = await this.db
      .selectFrom('threads')
      .select('id')
      .where('kind', '=', 'agent')
      .where('parent_thread_id', 'is not', null)
      .where(sql<boolean>`NOT EXISTS (SELECT 1 FROM threads p WHERE p.id = threads.parent_thread_id)`)
      .execute();

    return rows.map((row) => row.id);
  }

  async meta(threadId: string): Promise<{ queue?: Queue; usage?: ContextUsage }> {
    const row = await this.db.selectFrom('thread_meta').select(['queue', 'usage']).where('thread_id', '=', threadId).executeTakeFirst();

    return { queue: row?.queue ? JSON.parse(row.queue) : undefined, usage: row?.usage ? JSON.parse(row.usage) : undefined };
  }

  async setQueue(threadId: string, queue: Queue): Promise<void> {
    await this.setMeta(threadId, 'queue', queue.items.length || queue.paused ? JSON.stringify(queue) : null);
  }

  async setUsage(threadId: string, usage: ContextUsage | null): Promise<void> {
    await this.setMeta(threadId, 'usage', usage ? JSON.stringify(usage) : null);
  }

  private async setMeta(threadId: string, column: 'queue' | 'usage', value: string | null): Promise<void> {
    await this.assertOwnChat(threadId);
    await this.db
      .insertInto('thread_meta')
      .values({ thread_id: threadId, queue: column === 'queue' ? value : null, usage: column === 'usage' ? value : null })
      .onConflict((oc) => oc.column('thread_id').doUpdateSet({ [column]: value }))
      .execute();
  }

  resourceThreadId(threadId: string): Promise<string> {
    return ownerChatOf(this.db, threadId);
  }

  async sandboxChoice(id: string): Promise<boolean | null> {
    const seen = new Set<string>();
    let current: string | undefined = await ownerChatOf(this.db, id);
    while (current && !seen.has(current)) {
      seen.add(current);
      const row = await this.db.selectFrom('threads').select(['sandbox', 'kind', 'parent_thread_id']).where('id', '=', current).executeTakeFirst();
      if (row && row.sandbox !== null) {
        return Boolean(row.sandbox);
      }

      current = row?.kind && sandboxHeirs().includes(row.kind) && row.parent_thread_id ? await ownerChatOf(this.db, row.parent_thread_id) : undefined;
    }

    return null;
  }

  async sandboxFollowers(id: string): Promise<string[]> {
    const found = new Set([id]);
    for (const current of found) {
      const owned = await this.db
        .selectFrom('threads')
        .select('id')
        .where('parent_thread_id', '=', current)
        .where('kind', 'in', [...OWNED_KINDS])
        .execute();
      const heirs = [...sandboxHeirs()];
      const helpers = heirs.length
        ? await this.db
            .selectFrom('threads')
            .select('id')
            .where('parent_thread_id', '=', current)
            .where('kind', 'in', heirs)
            .where('sandbox', 'is', null)
            .execute()
        : [];
      for (const follower of [...owned, ...helpers]) {
        if (follower.id) {
          found.add(follower.id);
        }
      }
    }

    return [...found];
  }

  async hasMode(id: string, feature: string): Promise<boolean> {
    const row = await this.db.selectFrom('chat_modes').select('feature').where('thread_id', '=', id).where('feature', '=', feature).executeTakeFirst();

    return Boolean(row);
  }

  private async update(id: string, values: Partial<Selectable<ThreadsTable>>): Promise<ChatRecord | null> {
    await this.db.updateTable('threads').set(values).where('id', '=', id).execute();

    return this.changed(id);
  }

  async move(id: string, projectId: string | null): Promise<ChatRecord | null> {
    if (!projectId) {
      return this.update(id, { project_id: null });
    }

    const project = await this.db.selectFrom('projects').select('workspace_id').where('id', '=', projectId).executeTakeFirst();

    return this.update(id, { project_id: projectId, ...(project ? { workspace_id: project.workspace_id } : {}) });
  }

  moveWorkspace(id: string, workspaceId: string | null): Promise<ChatRecord | null> {
    return this.update(id, { workspace_id: workspaceId, project_id: null });
  }

  setPlan(id: string, isOn: boolean): Promise<ChatRecord | null> {
    return this.update(id, { plan: isOn ? 1 : 0 });
  }

  async setMode(id: string, feature: string, isOn: boolean): Promise<ChatRecord | null> {
    if (isOn) {
      await this.assertOwnChat(id);
      await this.db
        .insertInto('chat_modes')
        .values({ thread_id: id, feature })
        .onConflict((oc) => oc.doNothing())
        .execute();
    } else {
      await this.db.deleteFrom('chat_modes').where('thread_id', '=', id).where('feature', '=', feature).execute();
    }

    return this.changed(id);
  }

  setPermission(id: string, permission: PermissionMode): Promise<ChatRecord | null> {
    return this.update(id, { permission });
  }

  setSandbox(id: string, isEnabled: boolean): Promise<ChatRecord | null> {
    return this.update(id, { sandbox: isEnabled ? 1 : 0 });
  }

  setModel(id: string, model: string): Promise<ChatRecord | null> {
    return this.update(id, { model });
  }

  setKind(id: string, kind: ThreadKind): Promise<ChatRecord | null> {
    return this.update(id, { kind });
  }

  async canRetitle(id: string): Promise<boolean> {
    const row = await this.db.selectFrom('threads').select('title_source').where('id', '=', id).executeTakeFirst();

    return row?.title_source === 'default' || row?.title_source === 'provisional';
  }

  async setGeneratedTitle(id: string, title: string): Promise<ChatRecord | null> {
    if (!title.trim() || !(await this.canRetitle(id))) {
      return null;
    }

    return this.setTitle(id, title, 'generated');
  }

  rename(id: string, title: string): Promise<ChatRecord | null> {
    return this.setTitle(id, title, 'user');
  }

  private setTitle(id: string, title: string, titleSource: TitleSource): Promise<ChatRecord | null> {
    return this.update(id, { title: title.trim() || copy.system.artifacts.untitled, title_source: titleSource });
  }

  async fork(sourceId: string, fork: ChatFork): Promise<ForkedChat> {
    const { id, ...copied } = await forkChat(this.db, sourceId, fork);

    return { chat: (await this.changed(id))!, ...copied };
  }

  async rewind(id: string, cut: ChatCut): Promise<ChatRecord | null> {
    await rewindChat(this.db, id, cut);

    return this.changed(id);
  }

  async delete(id: string): Promise<void> {
    await deleteChat(this.db, id);
    await this.changed(id);
  }
}
