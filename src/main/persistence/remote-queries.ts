import { sql, type RawBuilder } from 'kysely';
import { HIT_END, HIT_START } from '../../shared/search';
import type { ScopedContentHit } from '../transcript-store';
import { insertWithId } from './insert';
import type { ArtifactSearchRow, DatabaseQueries } from './queries';

type Text = RawBuilder<string>;
type Search = (text: Text, words: string[], prefixes: boolean) => RawBuilder<boolean>;

function wordsOf(query: string): string[] {
  return query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function snippet(text: string, words: string[]): string {
  const matches = new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.join('|')})[\\p{L}\\p{N}]*`, 'giu');
  const at = text.search(matches);
  if (at < 0) {
    return '';
  }

  const start = Math.max(0, at - 60);
  const end = Math.min(text.length, at + 120);
  const excerpt = text.slice(start, end).replace(matches, (word) => HIT_START + word + HIT_END);

  return (start ? '…' : '') + excerpt + (end < text.length ? '…' : '');
}

function queries(match: Search, json: (key: string) => Text, containsText: DatabaseQueries['containsText']): DatabaseQueries {
  const messageText = json('text');
  const type = json('type');
  const namespace = json('ns');
  const title = sql<string>`a.title`;
  const body = sql<string>`CASE WHEN a.kind IN ('doc', 'file') THEN a.markdown ELSE '' END`;

  return {
    threadOrder: sql`threads.created_at desc, threads.id`,
    titleMatch(query) {
      const words = wordsOf(query);

      return words.length ? match(sql`threads.title`, words, true) : null;
    },
    async searchArtifacts(db, query, mode, visibility, limit) {
      const words = wordsOf(query);
      if (!words.length) {
        return [];
      }
      const result = await sql<ArtifactSearchRow & { body: string }>`
        SELECT a.thread_id AS ${sql.id('threadId')}, a.id, a.kind, a.format, a.title, ${body} AS body
        FROM artifacts a JOIN threads t ON t.id = a.thread_id
        WHERE t.mode = ${mode} AND ${visibility} AND ${match(sql`concat(${title}, ' ', ${body})`, words, false)}
        ORDER BY CASE WHEN ${match(title, words, false)} THEN 0 ELSE 1 END, a.updated_at DESC, a.id DESC
        LIMIT ${limit}`.execute(db);

      return result.rows.map(({ body, ...row }) => ({ ...row, snippet: snippet(body, words) }));
    },
    async searchContent(db, query, filters, limit) {
      const words = wordsOf(query);
      if (!words.length) {
        return [];
      }
      const where = sql.join([match(messageText, words, false), ...filters], sql` AND `);
      const result = await sql<ScopedContentHit>`
        SELECT t.id AS ${sql.id('threadId')}, t.title, t.kind, t.mode, t.updated_at AS ${sql.id('updatedAt')}, ${messageText} AS snippet
        FROM items i JOIN threads t ON t.id = i.thread_id
        WHERE (i.kind = 'user' OR (i.kind = 'event' AND ${type} = 'token' AND ${namespace} = '[]'))
          AND ${where}
        ORDER BY i.id DESC LIMIT ${limit * 5}`.execute(db);
      const seen = new Set<string>();

      return result.rows
        .filter((row) => !seen.has(row.threadId) && !!seen.add(row.threadId))
        .slice(0, limit)
        .map((row) => ({ ...row, snippet: snippet(row.snippet, words) }));
    },
    async orphanedRuns(db) {
      const result = await sql<{ thread_id: string }>`
        SELECT t.id AS thread_id FROM threads t
        WHERE (SELECT ${type} FROM items i WHERE i.thread_id = t.id AND i.kind = 'event'
          AND ${type} IN ('run_start', 'run_end') ORDER BY i.id DESC LIMIT 1) = 'run_start'`.execute(db);

      return result.rows.map((row) => row.thread_id);
    },
    containsText,
    async insertItem(db, item) {
      return (await insertWithId(db, db.insertInto('items').values(item))).id;
    }
  };
}

export const postgresQueries = queries(
  (text, words, prefixes) => {
    const search = words.map((word, index) => word + (prefixes || index === words.length - 1 ? ':*' : '')).join(' & ');

    return sql<boolean>`to_tsvector('simple', coalesce(${text}, '')) @@ to_tsquery('simple', ${search})`;
  },
  (key) => sql<string>`i.json::jsonb ->> ${key}`,
  (value) => sql<boolean>`strpos(json, ${value}) > 0`
);

// Imports carry explicit artifact and comment IDs. Advance each sequence without moving it backwards.
postgresQueries.afterImport = async (tx) => {
  for (const table of ['artifacts', 'comments']) {
    await sql`SELECT setval(pg_get_serial_sequence(${table}, 'id'),
      greatest(coalesce(max(id), 0), nextval(pg_get_serial_sequence(${table}, 'id'))))
      FROM ${sql.table(table)}`.execute(tx);
  }
};

export const mysqlQueries = queries(
  (text, words, prefixes) =>
    sql<boolean>`(${sql.join(
      words.map((word, index) => {
        const suffix = prefixes || index === words.length - 1 ? '' : '([^[:alnum:]]|$)';

        return sql`regexp_like(${text}, ${`(^|[^[:alnum:]])${word}${suffix}`}, 'i')`;
      }),
      sql` AND `
    )})`,
  (key) => sql<string>`json_unquote(json_extract(i.json, ${`$.${key}`}))`,
  (value) => sql<boolean>`locate(${value}, json) > 0`
);
