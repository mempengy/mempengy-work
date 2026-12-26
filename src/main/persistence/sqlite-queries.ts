import { sql } from 'kysely';
import { HIT_END, HIT_START } from '../../shared/search';
import type { ScopedContentHit } from '../transcript-store';
import type { ArtifactSearchRow, DatabaseQueries } from './queries';

/**
 * What was typed, as an FTS5 query: every word must be there, and the last one matches by prefix so results follow the typing.
 * Null when there is no word to look for.
 */
function toMatch(query: string): string | null {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

  return words.length ? words.map((word, i) => `"${word}"${i === words.length - 1 ? '*' : ''}`).join(' ') : null;
}

export const sqliteQueries: DatabaseQueries = {
  threadOrder: sql`threads.rowid`,
  titleMatch(query) {
    const words = query
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .match(/[\p{L}\p{N}]+/gu);
    if (!words) {
      return null;
    }

    const match = words.map((word) => `"${word}"*`).join(' ');
    return sql<boolean>`id IN (SELECT thread_id FROM thread_titles WHERE thread_titles MATCH ${match})`;
  },
  async searchArtifacts(db, query, mode, visibility, limit) {
    const match = toMatch(query);
    if (!match) {
      return [];
    }

    const result = await sql<ArtifactSearchRow>`
      SELECT a.thread_id AS threadId, a.id, a.kind, a.format, a.title, snippet(artifacts_fts, 1, ${HIT_START}, ${HIT_END}, '…', 14) AS snippet
      FROM artifacts_fts f JOIN artifacts a ON a.id = f.rowid JOIN threads t ON t.id = a.thread_id
      WHERE artifacts_fts MATCH ${match} AND coalesce(t.mode, 'work') = ${mode} AND ${visibility}
      ORDER BY bm25(artifacts_fts, 10.0, 1.0), a.updated_at DESC LIMIT ${limit}`.execute(db);

    return result.rows;
  },
  async searchContent(db, query, filters, limit) {
    const match = toMatch(query);
    if (!match) {
      return [];
    }
    const where = sql.join([sql`items_fts MATCH ${match}`, ...filters], sql` AND `);
    const result = await sql<ScopedContentHit>`
      SELECT f.thread_id AS threadId, t.title AS title, t.kind AS kind, t.mode AS mode, t.updated_at AS updatedAt,
             snippet(items_fts, 0, ${HIT_START}, ${HIT_END}, '…', 14) AS snippet
      FROM items_fts f JOIN threads t ON t.id = f.thread_id
      WHERE ${where}
      ORDER BY rank LIMIT ${limit * 5}`.execute(db);
    const seen = new Set<string>();

    return result.rows.filter((row) => !seen.has(row.threadId) && !!seen.add(row.threadId)).slice(0, limit);
  },
  async orphanedRuns(db) {
    const result = await sql<{ thread_id: string }>`
      SELECT t.id AS thread_id FROM threads t
      WHERE (
        SELECT json_extract(i.json, '$.type') FROM items i INDEXED BY items_thread
        WHERE i.thread_id = t.id AND i.kind = 'event'
          AND json_extract(i.json, '$.type') IN ('run_start', 'run_end')
        ORDER BY i.id DESC LIMIT 1
      ) = 'run_start'`.execute(db);

    return result.rows.map((row) => row.thread_id);
  },
  containsText: (value) => sql<boolean>`instr(json, ${value}) > 0`,
  async insertItem(db, item) {
    const result = await db.insertInto('items').values(item).executeTakeFirst();
    return Number(result.insertId);
  }
};
