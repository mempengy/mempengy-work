import { provisionalTitle } from '../shared/title';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { AgentEvent, PermissionMode, ThreadMode } from '../shared/events';
import type { ThreadRow } from '../shared/ipc';
import { and, asc, eq, notExists, sql, type SQLWrapper } from 'drizzle-orm';
import { migrateDatabase, orm } from './migrations';
import { huddleMembers, items, sideChats, threads } from './schema';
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

/** A chat with a row in one of these belongs to another chat: it is left out of the chat list and of search. */
export const HIDDEN_CHATS = [sideChats, huddleMembers];

/** The condition that the chat with this id is one of the user's own, not hidden. */
export const listed = (id: SQLWrapper) => and(...HIDDEN_CHATS.map((hidden) => notExists(sql`(SELECT 1 FROM ${hidden} WHERE ${hidden.threadId} = ${id})`)))!;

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
      title = copy.system.chats.newTitle,
      projectId = null,
      parentId = null,
      workspaceId = null,
      mode = 'work',
      permission = null
    }: {
      title?: string;
      projectId?: string | null;
      parentId?: string | null;
      workspaceId?: string | null;
      mode?: ThreadMode;
      permission?: PermissionMode | null;
    } = {}
  ): ThreadRow {
    const now = Date.now();
    const id = randomUUID();
    this.orm
      .insert(threads)
      .values({ id, title, workspace, workspaceId, projectId, parentThreadId: parentId, model, mode, permission, createdAt: now, updatedAt: now })
      .run();

    return { id, title, workspace, workspaceId, projectId, parentId, model, mode, plan: false, huddle: false, permission, updatedAt: now };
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

  rename(id: string, title: string) {
    this.orm
      .update(threads)
      .set({ title: title.trim() || copy.system.artifacts.untitled })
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
