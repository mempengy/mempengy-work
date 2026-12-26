import type { SqlDialect } from './database';

/** PostgreSQL schema capabilities for Kysely migrations. */
export const postgresSchema: SqlDialect = {
  autoId: { type: 'serial', build: (column) => column.primaryKey() },
  binary: 'bytea',
  searchIndexes: [
    `CREATE INDEX IF NOT EXISTS artifacts_fts_idx ON artifacts USING gin (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(markdown, '')))`,
    `CREATE INDEX IF NOT EXISTS thread_titles_fts_idx ON threads USING gin (to_tsvector('english', coalesce(title, '')))`
  ]
};
