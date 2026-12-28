import { randomUUID } from 'node:crypto';
import type { PermissionMode, ThreadMode } from '@mempengy/shared/events';
import type { Queue } from '@mempengy/shared/queue';
import type { SideChatInfo, SideChatSource, ThreadRow } from '@mempengy/shared/ipc';
import { sql, type Selectable } from 'kysely';
import { OWNED_KINDS, ownerChatOfAsync } from './chat-owner';
import { kindsWith } from '@mempengy/shared/thread-kinds';
import type { AppDb, ThreadKind, ThreadsTable, TitleSource } from './domains';
import { copy } from '@mempengy/themes/active';
import { Synced, type Cluster } from './cluster';
import { currentOwnerId, isUnscopedNow, LOCAL_OWNER_ID, runAsOwner, runUnscoped } from './ownership';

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

/** A chat of one of these kinds belongs to another chat: it is left out of the chat list and of search. */
const HIDDEN_KINDS: ThreadKind[] = ['side', 'agent'];
/** Chats of their own that follow the sandbox choice of the chat that started them, until they make one. */
const sandboxHeirs = (): readonly ThreadKind[] => kindsWith('inheritsSandbox');
const internalKinds = (): ThreadKind[] => ['side', 'agent', ...kindsWith('isInternal')];

/** Legacy chats with a null kind are visible. */
const excludeKinds = (column: string, kinds: ThreadKind[]) => sql<boolean>`(${sql.ref(column)} IS NULL OR ${sql.ref(column)} NOT IN (${sql.join(kinds)}))`;

export const listedSql = (columnRef = 'kind') => excludeKinds(columnRef, HIDDEN_KINDS);
export const userChatsOnlySql = (columnRef = 'kind') => excludeKinds(columnRef, internalKinds());

function toThreadRow(row: Selectable<ThreadsTable>, modesJoined: string | null | undefined): ThreadRow {
  return {
    id: row.id,
    title: row.title,
    workspace: row.workspace,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    parentId: row.parent_thread_id,
    model: row.model,
    mode: row.mode,
    plan: Boolean(row.plan),
    modes: modesJoined ? String(modesJoined).split(',') : [],
    permission: row.permission,
    sandbox: row.sandbox === null ? null : Boolean(row.sandbox),
    updatedAt: row.updated_at
  };
}

function toSummaryRow(
  row: Pick<Selectable<ThreadsTable>, 'id' | 'title' | 'kind' | 'mode' | 'project_id' | 'workspace_id' | 'parent_thread_id' | 'updated_at'>
): ChatSummaryRow {
  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    mode: row.mode,
    projectId: row.project_id,
    workspaceId: row.workspace_id,
    parentId: row.parent_thread_id,
    updatedAt: row.updated_at
  };
}

export interface CachedThreadMeta {
  id: string;
  /** Whose chat it is. */
  ownerId: string;
  title: string;
  kind: ThreadKind | null;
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

/** The chats: what each is, what it is called, how it is set up and what waits in it. What was said in them is in `TranscriptStore`. */
export class ThreadStore {
  private readonly metaCache = new Map<string, CachedThreadMeta>();

  constructor(private readonly db: AppDb) {}

  private synced?: Synced;

  /**
   * Keeps the chats' cache in step with the other servers on this database: a change made here is announced, and a change announced by
   * another is read from the database into this cache.
   */
  joinCluster(cluster: Cluster): void {
    const synced = new Synced(cluster, 'threads');
    this.synced = synced;
    synced.listen((id) => this.reloadCached(id as string));
  }

  private announce(id: string): void {
    this.synced?.announce(id);
  }

  /** Reads one chat's row (and its modes) again, or forgets the chat when it is gone. */
  private async reloadCached(id: string): Promise<void> {
    const [row, modes] = await runUnscoped(() =>
      Promise.all([
        this.db.selectFrom('threads').selectAll().where('id', '=', id).executeTakeFirst(),
        this.db.selectFrom('chat_modes').select('feature').where('thread_id', '=', id).execute()
      ])
    );
    if (row) {
      this.cacheRow(
        row,
        modes.map((mode) => mode.feature)
      );
    } else {
      this.metaCache.delete(id);
    }
  }

  private cacheRow(row: Selectable<ThreadsTable>, modes?: Iterable<string>) {
    const existing = this.metaCache.get(row.id);
    this.metaCache.set(row.id, {
      id: row.id,
      ownerId: row.owner_id,
      title: row.title,
      kind: row.kind,
      mode: row.mode,
      plan: Boolean(row.plan),
      permission: row.permission,
      sandbox: row.sandbox === null ? null : Boolean(row.sandbox),
      parentId: row.parent_thread_id,
      workspaceId: row.workspace_id,
      model: row.model,
      modes: modes ? new Set(modes) : (existing?.modes ?? new Set())
    });
  }

  /** Populate the in-memory metadata cache for synchronous hook readers (called once at startup). */
  async hydrateCache(): Promise<void> {
    // Everyone's chats: the cache is read by owner-less hooks, which look a chat up by its id.
    const [rows, modeRows] = await runUnscoped(() =>
      Promise.all([this.db.selectFrom('threads').selectAll().execute(), this.db.selectFrom('chat_modes').select(['thread_id', 'feature']).execute()])
    );
    const modesByThread = new Map<string, string[]>();
    for (const row of modeRows) {
      const list = modesByThread.get(row.thread_id);
      if (list) {
        list.push(row.feature);
      } else {
        modesByThread.set(row.thread_id, [row.feature]);
      }
    }

    this.metaCache.clear();
    for (const row of rows) {
      this.cacheRow(row, modesByThread.get(row.id) ?? []);
    }
  }

  /** Synchronous read of cached thread metadata for hot non-async hooks (`coreTools`, `run-hooks`, `snapshotHooked`). */
  cached(id: string): CachedThreadMeta | null {
    return this.metaCache.get(id) ?? null;
  }

  /** Whose chat this is, when it is known. */
  ownerOf(id: string): string | undefined {
    return this.metaCache.get(id)?.ownerId;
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

  /** Synchronous list of cached thread IDs for startup orphan sweeps. */
  cachedIds(): string[] {
    return [...this.metaCache.keys()];
  }

  /** Synchronous owner lookup from cache (matches `ownerChatOfAsync`). */
  cachedResourceThreadId(threadId: string): string {
    const seen = new Set<string>();
    let current: string | undefined = threadId;
    while (current && !seen.has(current)) {
      seen.add(current);
      const row = this.metaCache.get(current);
      if (row?.kind && OWNED_KINDS.includes(row.kind) && row.parentId) {
        current = row.parentId;
        continue;
      }

      return current;
    }

    return threadId;
  }

  /** Synchronous sandbox choice lookup from cache (matches `sandboxChoice`). */
  cachedSandboxChoice(id: string): boolean | null {
    const seen = new Set<string>();
    let current: string | undefined = this.cachedResourceThreadId(id);
    while (current && !seen.has(current)) {
      seen.add(current);
      const row = this.metaCache.get(current);
      if (row && row.sandbox !== null) {
        return row.sandbox;
      }

      current = row?.kind && sandboxHeirs().includes(row.kind) && row.parentId ? this.cachedResourceThreadId(row.parentId) : undefined;
    }

    return null;
  }

  /** Synchronous feature-mode check from cache (matches `hasMode`). */
  cachedHasMode(id: string, feature: string): boolean {
    return this.metaCache.get(id)?.modes.has(feature) ?? false;
  }

  private async modesFor(ids: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (!ids.length) {
      return out;
    }

    const rows = await this.db.selectFrom('chat_modes').select(['thread_id', 'feature']).where('thread_id', 'in', ids).execute();
    for (const row of rows) {
      const list = out.get(row.thread_id);
      if (list) {
        list.push(row.feature);
      } else {
        out.set(row.thread_id, [row.feature]);
      }
    }

    return out;
  }

  private async hydrate(rows: Selectable<ThreadsTable>[]): Promise<ThreadRow[]> {
    const modes = await this.modesFor(rows.map((row) => row.id));

    return rows.map((row) => {
      const list = modes.get(row.id) ?? [];
      this.cacheRow(row, list);

      return { ...toThreadRow(row, null), modes: list };
    });
  }

  async get(id: string): Promise<ThreadRow | null> {
    const row = await this.db.selectFrom('threads').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) {
      return null;
    }

    const [hydrated] = await this.hydrate([row]);

    return hydrated;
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
  ): Promise<ThreadRow> {
    const now = Date.now();
    const id = randomUUID();
    const shownTitle = title ?? copy.system.chats.newTitle;
    await this.db
      .insertInto('threads')
      .values({
        id,
        title: shownTitle,
        title_source: titleSource,
        kind: 'chat',
        workspace,
        workspace_id: workspaceId,
        project_id: projectId,
        parent_thread_id: parentId,
        model,
        mode,
        permission,
        sandbox: sandbox === null ? null : sandbox ? 1 : 0,
        created_at: now,
        updated_at: now
      })
      .execute();

    this.metaCache.set(id, {
      id,
      ownerId: currentOwnerId(),
      title: shownTitle,
      kind: 'chat',
      mode,
      plan: false,
      permission,
      sandbox,
      parentId,
      workspaceId,
      model,
      modes: new Set()
    });
    this.announce(id);

    return { id, title: shownTitle, workspace, workspaceId, projectId, parentId, model, mode, plan: false, modes: [], permission, sandbox, updatedAt: now };
  }

  /** What a chat remembers beside its transcript: messages waiting to be sent, and the last context usage. */
  async meta(threadId: string): Promise<{ queue?: Queue; usage?: { input: number; limit: number } }> {
    const row = await this.db.selectFrom('thread_meta').select(['queue', 'usage']).where('thread_id', '=', threadId).executeTakeFirst();

    return { queue: row?.queue ? JSON.parse(row.queue) : undefined, usage: row?.usage ? JSON.parse(row.usage) : undefined };
  }

  /** An empty queue is not stored. */
  async setQueue(threadId: string, queue: Queue): Promise<void> {
    await this.setMeta(threadId, 'queue', queue.items.length || queue.paused ? JSON.stringify(queue) : null);
  }

  async setUsage(threadId: string, usage: { input: number; limit: number } | null): Promise<void> {
    await this.setMeta(threadId, 'usage', usage ? JSON.stringify(usage) : null);
  }

  private async setMeta(threadId: string, column: 'queue' | 'usage', value: string | null): Promise<void> {
    await this.db
      .insertInto('thread_meta')
      .values({ thread_id: threadId, queue: column === 'queue' ? value : null, usage: column === 'usage' ? value : null })
      .onConflict((oc) => oc.column('thread_id').doUpdateSet({ [column]: value }))
      .execute();
  }

  /** The id of every chat, hidden ones too. */
  async allIds(): Promise<string[]> {
    const rows = await this.db.selectFrom('threads').select('id').execute();

    return rows.map((row) => row.id);
  }

  async list(): Promise<ThreadRow[]> {
    const rows = await this.db
      .selectFrom('threads')
      .selectAll()
      .where(listedSql('kind'))
      .orderBy('updated_at', 'desc')
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .execute();

    return this.hydrate(rows);
  }

  /** Sidebar pages use the same stable ordering and visibility rules as the full list. */
  async page(offset: number, size: number): Promise<{ rows: ThreadRow[]; more: boolean }> {
    const limit = Math.min(500, Math.max(1, Math.trunc(size)));
    const rows = await this.db
      .selectFrom('threads')
      .selectAll()
      .where(listedSql('kind'))
      .orderBy('updated_at', 'desc')
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .offset(Math.max(0, Math.trunc(offset)))
      .execute();

    return { rows: await this.hydrate(rows.slice(0, limit)), more: rows.length > limit };
  }

  /** Titles match a prefix of every word, even for chats outside the loaded sidebar pages. */
  async searchTitles(query: string, mode: ThreadMode): Promise<ThreadRow[]> {
    const match = this.db.primitives.fullTextMatch({ indexName: 'thread_titles_fts', tableAlias: 'threads', columns: [sql<string>`threads.title`] }, query, {
      prefixAll: true
    });
    if (!match) {
      return [];
    }

    const rows = await this.db
      .selectFrom('threads')
      .selectAll()
      .where(listedSql('kind'))
      .where('mode', '=', mode)
      .where(match)
      .orderBy('updated_at', 'desc')
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(8)
      .execute();

    return this.hydrate(rows);
  }

  /** Summary metadata for one chat. */
  async summary(id: string): Promise<ChatSummaryRow | null> {
    const row = await this.db
      .selectFrom('threads')
      .select(['id', 'title', 'kind', 'mode', 'project_id', 'workspace_id', 'parent_thread_id', 'updated_at'])
      .where('id', '=', id)
      .executeTakeFirst();

    return row ? toSummaryRow(row) : null;
  }

  /** Lists chats scoped by project, workspace, or parent thread, optionally including internal threads (workers, agents, side chats). */
  async listScoped({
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
  } = {}): Promise<ChatSummaryRow[]> {
    let query = this.db.selectFrom('threads').select(['id', 'title', 'kind', 'mode', 'project_id', 'workspace_id', 'parent_thread_id', 'updated_at']);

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

  /**
   * Chats a feature ran for a chat that is gone (an expert's work log): they are deleted with it, and this finds those that were not. A
   * fork also has a missing parent, but is a chat of its own.
   */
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

  /** Side chats and agents have their own transcript and checkpoints, but share the resources of the chat they belong to. */
  async resourceThreadId(threadId: string): Promise<string> {
    return ownerChatOfAsync(this.db, threadId);
  }

  async move(id: string, projectId: string | null): Promise<void> {
    if (projectId) {
      const proj = await this.db.selectFrom('projects').select('workspace_id').where('id', '=', projectId).executeTakeFirst();
      await this.db
        .updateTable('threads')
        .set({ project_id: projectId, ...(proj ? { workspace_id: proj.workspace_id } : {}) })
        .where('id', '=', id)
        .execute();
      const moved = this.metaCache.get(id);
      if (moved && proj) {
        moved.workspaceId = proj.workspace_id;
      }
    } else {
      await this.db.updateTable('threads').set({ project_id: null }).where('id', '=', id).execute();
    }

    this.announce(id);
  }

  async moveWorkspace(id: string, workspaceId: string | null): Promise<void> {
    await this.db.updateTable('threads').set({ workspace_id: workspaceId, project_id: null }).where('id', '=', id).execute();
    const cached = this.metaCache.get(id);
    if (cached) {
      cached.workspaceId = workspaceId;
    }

    this.announce(id);
  }

  async setPlan(id: string, on: boolean): Promise<void> {
    await this.db
      .updateTable('threads')
      .set({ plan: on ? 1 : 0 })
      .where('id', '=', id)
      .execute();
    const cached = this.metaCache.get(id);
    if (cached) {
      cached.plan = on;
    }

    this.announce(id);
  }

  /** A feature switches one of its modes on or off for a chat. */
  async setMode(id: string, feature: string, on: boolean): Promise<void> {
    if (on) {
      await this.db
        .insertInto('chat_modes')
        .values({ thread_id: id, feature })
        .onConflict((oc) => oc.doNothing())
        .execute();
      this.metaCache.get(id)?.modes.add(feature);
      this.announce(id);
    } else {
      await this.db.deleteFrom('chat_modes').where('thread_id', '=', id).where('feature', '=', feature).execute();
      this.metaCache.get(id)?.modes.delete(feature);
      this.announce(id);
    }
  }

  async hasMode(id: string, feature: string): Promise<boolean> {
    const row = await this.db.selectFrom('chat_modes').select('feature').where('thread_id', '=', id).where('feature', '=', feature).executeTakeFirst();

    return Boolean(row);
  }

  async setPermission(id: string, permission: PermissionMode): Promise<void> {
    await this.db.updateTable('threads').set({ permission }).where('id', '=', id).execute();
    const cached = this.metaCache.get(id);
    if (cached) {
      cached.permission = permission;
    }

    this.announce(id);
  }

  async setSandbox(id: string, isEnabled: boolean): Promise<void> {
    await this.db
      .updateTable('threads')
      .set({ sandbox: isEnabled ? 1 : 0 })
      .where('id', '=', id)
      .execute();
    const cached = this.metaCache.get(id);
    if (cached) {
      cached.sandbox = isEnabled;
    }

    this.announce(id);
  }

  /**
   * The sandbox choice that applies to a chat: its own, else that of the chat it works for (a side chat's or agent's owner,
   * the chat that started one of an `inheritsSandbox` kind). Null when none of them chose, so the setting applies.
   */
  async sandboxChoice(id: string): Promise<boolean | null> {
    const seen = new Set<string>();
    let current: string | undefined = await ownerChatOfAsync(this.db, id);
    while (current && !seen.has(current)) {
      seen.add(current);
      const row = await this.db.selectFrom('threads').select(['sandbox', 'kind', 'parent_thread_id']).where('id', '=', current).executeTakeFirst();
      if (row && row.sandbox !== null) {
        return Boolean(row.sandbox);
      }

      current = row?.kind && sandboxHeirs().includes(row.kind) && row.parent_thread_id ? await ownerChatOfAsync(this.db, row.parent_thread_id) : undefined;
    }

    return null;
  }

  /** The chat and every chat whose sandbox follows its choice: none of them may be running when it changes. */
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

  async setModel(id: string, model: string): Promise<void> {
    await this.db.updateTable('threads').set({ model }).where('id', '=', id).execute();
    const cached = this.metaCache.get(id);
    if (cached) {
      cached.model = model;
    }

    this.announce(id);
  }

  /** Whether a generated title may still replace this one: nobody chose it, and none was written yet. */
  async canRetitle(id: string): Promise<boolean> {
    const source = await this.titleSource(id);

    return source === 'default' || source === 'provisional';
  }

  /** The first message names the chat until a better title is written. A chat that already has a title of its own keeps it. */
  async setProvisionalTitle(id: string, title: string): Promise<void> {
    if (title && (await this.titleSource(id)) === 'default') {
      await this.setTitle(id, title, 'provisional');
    }
  }

  /** Set a generated title, but only while the thread still has its provisional one. Side chats start with one made from their source. */
  async setGeneratedTitle(id: string, title: string): Promise<boolean> {
    if (!title.trim() || !(await this.canRetitle(id))) {
      return false;
    }

    await this.setTitle(id, title, 'generated');

    return true;
  }

  private async titleSource(id: string): Promise<TitleSource | null> {
    const row = await this.db.selectFrom('threads').select('title_source').where('id', '=', id).executeTakeFirst();

    return row?.title_source ?? null;
  }

  /** The user names the chat: no generated title replaces it from now on. */
  async rename(id: string, title: string): Promise<void> {
    await this.setTitle(id, title, 'user');
  }

  private async setTitle(id: string, title: string, titleSource: TitleSource): Promise<void> {
    await this.db
      .updateTable('threads')
      .set({ title: title.trim() || copy.system.artifacts.untitled, title_source: titleSource })
      .where('id', '=', id)
      .execute();
  }

  /** Something happened in the chat: it moves up the list. */
  async touch(id: string): Promise<void> {
    await this.db.updateTable('threads').set({ updated_at: Date.now() }).where('id', '=', id).execute();
  }

  /** Its transcript, documents and other records go with it. */
  async delete(id: string): Promise<void> {
    await this.db.deleteFrom('threads').where('id', '=', id).execute();
    this.metaCache.delete(id);
    this.announce(id);
  }

  /** A new thread set up like `sourceId`, with nothing said in it yet: `TranscriptStore.copy` brings the messages. */
  async clone(
    sourceId: string,
    { title, titleSource, parentId = sourceId }: { title?: string; titleSource?: TitleSource; parentId?: string } = {}
  ): Promise<ThreadRow> {
    const source = await this.get(sourceId);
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
  async setKind(threadId: string, kind: ThreadKind): Promise<void> {
    await this.db.updateTable('threads').set({ kind }).where('id', '=', threadId).execute();
    const cached = this.metaCache.get(threadId);
    if (cached) {
      cached.kind = kind;
    }

    this.announce(threadId);
  }

  async markSideChat(threadId: string, source: SideChatSource): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      await tx.insertInto('side_chats').values({ thread_id: threadId, source_type: source.type, source_label: source.label, quote: source.quote }).execute();
      await tx.updateTable('threads').set({ kind: 'side' }).where('id', '=', threadId).execute();
    });
    const cached = this.metaCache.get(threadId);
    if (cached) {
      cached.kind = 'side';
    }

    this.announce(threadId);
  }

  async sideChats(parentId: string): Promise<SideChatInfo[]> {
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

    const modes = await this.modesFor(rows.map((row) => row.id));

    return rows.map((row) => ({
      thread: { ...toThreadRow(row, null), modes: modes.get(row.id) ?? [] },
      source: { type: row.source_type as SideChatSource['type'], label: row.source_label, quote: row.quote }
    }));
  }
}
