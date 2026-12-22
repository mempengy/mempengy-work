import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { AgentEvent, PermissionMode, ThreadMode } from '../shared/events';
import type { ThreadRow } from '../shared/ipc';
import { and, asc, eq, sql, type SQLWrapper } from 'drizzle-orm';
import { migrateDatabase, orm } from './migrations';
import { items, threads, type ThreadKind, type TitleSource } from './schema';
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
  huddle: threads.huddle,
  permission: threads.permission,
  updatedAt: threads.updatedAt
};

/** A chat of one of these kinds belongs to another chat: it is left out of the chat list and of search. */
const HIDDEN_KINDS: ThreadKind[] = ['side', 'member'];

/** The condition that a chat of this kind is one of the user's own, not hidden. `IS NOT` keeps a chat whose kind is not known yet. */
export const listed = (kind: SQLWrapper) => and(...HIDDEN_KINDS.map((hidden) => sql`${kind} IS NOT ${hidden}`))!;

/** The chat rows themselves, and the buffered writer the transcript shares. */
export class ThreadTable {
  readonly db: DatabaseSync;

  protected orm;

  protected pending = new Map<string, { type: 'token' | 'thought'; ns: string[]; task?: string; text: string }>(); // coalesced token and reasoning runs

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL');
    migrateDatabase(this.db);
    this.orm = orm(this.db);
    this.db.exec('PRAGMA foreign_keys = ON');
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
      permission = null
    }: {
      title?: string;
      /** A given title counts as chosen unless this says otherwise. */
      titleSource?: TitleSource;
      projectId?: string | null;
      parentId?: string | null;
      workspaceId?: string | null;
      mode?: ThreadMode;
      permission?: PermissionMode | null;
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
        createdAt: now,
        updatedAt: now
      })
      .run();

    return { id, title: shownTitle, workspace, workspaceId, projectId, parentId, model, mode, plan: false, huddle: false, permission, updatedAt: now };
  }

  /**
   * The first message, if the thread still carries the title made from it (or from a side chat's source). A thread the user renamed,
   * or that already has a written title, returns null, so a generated title never overwrites a chosen one.
   */
  untitled(id: string): { text: string } | null {
    const first = this.orm
      .select({ json: items.json })
      .from(items)
      .where(and(eq(items.threadId, id), eq(items.kind, 'user')))
      .orderBy(asc(items.id))
      .limit(1)
      .get();
    const source = this.titleSource(id);
    if (!first || (source !== 'default' && source !== 'provisional')) {
      return null;
    }

    return { text: (JSON.parse(first.json) as { text: string }).text };
  }

  protected titleSource(id: string): TitleSource | null {
    return this.orm.select({ source: threads.titleSource }).from(threads).where(eq(threads.id, id)).get()?.source ?? null;
  }

  /** The user names the chat: no generated title replaces it from now on. */
  rename(id: string, title: string) {
    this.setTitle(id, title, 'user');
  }

  protected setTitle(id: string, title: string, titleSource: TitleSource) {
    this.orm
      .update(threads)
      .set({ title: title.trim() || copy.system.artifacts.untitled, titleSource })
      .where(eq(threads.id, id))
      .run();
  }

  protected touch(id: string) {
    this.orm.update(threads).set({ updatedAt: Date.now() }).where(eq(threads.id, id)).run();
  }

  protected flush(threadId: string) {
    const pending = this.pending.get(threadId);
    if (!pending) {
      return;
    }

    this.pending.delete(threadId);
    this.insert(threadId, 'event', {
      type: pending.type,
      ns: pending.ns,
      ...(pending.task ? { task: pending.task } : {}),
      text: pending.text
    } satisfies AgentEvent);
  }

  flushAll() {
    for (const id of [...this.pending.keys()]) {
      this.flush(id);
    }
  }

  protected insert(threadId: string, kind: string, payload: unknown): number {
    return Number(
      this.orm
        .insert(items)
        .values({ threadId, kind, json: JSON.stringify(payload), at: Date.now() })
        .run().lastInsertRowid
    );
  }

  close() {
    this.flushAll();
    this.db.close();
  }
}
