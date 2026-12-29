// What a chat's row and modes are read into.
import type { Selectable } from 'kysely';
import type { AppDb, ThreadsTable } from '../../domains';
import type { ChatRecord, ChatSummaryRow } from '../types';

export function toChatRecord(row: Selectable<ThreadsTable>, modes: string[]): ChatRecord {
  return {
    id: row.id,
    ownerId: row.owner_id,
    kind: row.kind,
    title: row.title,
    workspace: row.workspace,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    parentId: row.parent_thread_id,
    model: row.model,
    mode: row.mode,
    plan: Boolean(row.plan),
    modes,
    permission: row.permission,
    sandbox: row.sandbox === null ? null : Boolean(row.sandbox),
    updatedAt: row.updated_at
  };
}

export const SUMMARY_COLUMNS = ['id', 'title', 'kind', 'mode', 'project_id', 'workspace_id', 'parent_thread_id', 'updated_at'] as const;

export function toSummaryRow(row: Pick<Selectable<ThreadsTable>, (typeof SUMMARY_COLUMNS)[number]>): ChatSummaryRow {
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

/** The modes of each of these chats, or of every chat there is when none is named. */
export async function modesByChat(db: Pick<AppDb, 'selectFrom'>, ids?: string[]): Promise<Map<string, string[]>> {
  const modes = new Map<string, string[]>();
  if (ids && !ids.length) {
    return modes;
  }

  let query = db.selectFrom('chat_modes').select(['thread_id', 'feature']);
  if (ids) {
    query = query.where('thread_id', 'in', ids);
  }

  for (const row of await query.execute()) {
    const list = modes.get(row.thread_id);
    if (list) {
      list.push(row.feature);
    } else {
      modes.set(row.thread_id, [row.feature]);
    }
  }

  return modes;
}

/** Every chat the query rule lets through, listed or not: the caller's own, or everyone's when nothing narrows it. */
export async function readChats(db: Pick<AppDb, 'selectFrom'>): Promise<ChatRecord[]> {
  const [rows, modes] = await Promise.all([db.selectFrom('threads').selectAll().execute(), modesByChat(db)]);

  return rows.map((row) => toChatRecord(row, modes.get(row.id) ?? []));
}
