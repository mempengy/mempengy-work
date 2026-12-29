// What is asked of the database about every user at once. Only the side that has the database may, so none of it is a data operation:
// whoever acts on an answer does so as the owner it names.
import { sql } from 'kysely';
import type { AppDb } from '../../domains';
import { runUnscoped } from '../../ownership';
import type { ChatRecord } from '../types';
import { modesByChat, toChatRecord } from './chat-records';

export interface OrphanedRun {
  threadId: string;
  ownerId: string;
}

/** Everyone's chats, for a process that answers for all of them. */
export function readEveryChat(db: AppDb): Promise<ChatRecord[]> {
  return runUnscoped(async () => {
    const [rows, modes] = await Promise.all([db.selectFrom('threads').selectAll().execute(), modesByChat(db)]);

    return rows.map((row) => toChatRecord(row, modes.get(row.id) ?? []));
  });
}

/**
 * Chats whose log says a run started and never ended: the app quit or crashed mid-run. A run that stopped to ask the user
 * ends with `run_end` too (reason "interrupted"), so those are not listed.
 */
export function findOrphanedRuns(db: AppDb): Promise<OrphanedRun[]> {
  return runUnscoped(async () => {
    const eventType = db.primitives.jsonExtract(sql`i.json`, 'type');
    const result = await sql<{ thread_id: string; owner_id: string }>`
      SELECT t.id AS thread_id, t.owner_id FROM threads t
      WHERE (
        SELECT ${eventType} FROM items i
        WHERE i.thread_id = t.id AND i.kind = 'event'
          AND ${eventType} IN ('run_start', 'run_end')
        ORDER BY i.id DESC LIMIT 1
      ) = 'run_start'`.execute(db);

    return result.rows.map((row) => ({ threadId: row.thread_id, ownerId: row.owner_id }));
  });
}
