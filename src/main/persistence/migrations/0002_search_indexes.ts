import { sql, type Kysely } from 'kysely';
import type { SqlDialect } from '../database';

/** Custom migration: full-text search indexes (SQLite FTS5 virtual tables/triggers vs PostgreSQL GIN tsvector). */
export function rawStatements(dialect: SqlDialect): string[] {
  if (dialect === 'postgres') {
    return [
      `CREATE INDEX IF NOT EXISTS artifacts_fts_idx ON artifacts USING gin (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(markdown, '')))`,
      `CREATE INDEX IF NOT EXISTS thread_titles_fts_idx ON threads USING gin (to_tsvector('english', coalesce(title, '')))`
    ];
  }

  return [
    `CREATE VIRTUAL TABLE IF NOT EXISTS artifacts_fts USING fts5(title, body, tokenize = 'unicode61 remove_diacritics 2')`,
    `CREATE TRIGGER IF NOT EXISTS artifacts_fts_ai AFTER INSERT ON artifacts BEGIN
      INSERT INTO artifacts_fts (rowid, title, body)
      VALUES (NEW.id, NEW.title, CASE WHEN NEW.kind IN ('doc', 'file') THEN NEW.markdown ELSE '' END);
    END`,
    `CREATE TRIGGER IF NOT EXISTS artifacts_fts_au AFTER UPDATE OF title, markdown, kind ON artifacts
    WHEN (OLD.title IS NOT NEW.title OR OLD.markdown IS NOT NEW.markdown OR OLD.kind IS NOT NEW.kind) BEGIN
      DELETE FROM artifacts_fts WHERE rowid = OLD.id;
      INSERT INTO artifacts_fts (rowid, title, body)
      VALUES (NEW.id, NEW.title, CASE WHEN NEW.kind IN ('doc', 'file') THEN NEW.markdown ELSE '' END);
    END`,
    `CREATE TRIGGER IF NOT EXISTS artifacts_fts_ad AFTER DELETE ON artifacts BEGIN
      DELETE FROM artifacts_fts WHERE rowid = OLD.id;
    END`,
    `CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(text, thread_id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2')`,
    `CREATE TRIGGER IF NOT EXISTS items_fts_ai AFTER INSERT ON items
    WHEN (NEW.kind = 'user' OR (NEW.kind = 'event' AND json_extract(NEW.json, '$.type') = 'token' AND json_array_length(json_extract(NEW.json, '$.ns')) = 0)) BEGIN
      INSERT INTO items_fts (rowid, text, thread_id) VALUES (NEW.id, json_extract(NEW.json, '$.text'), NEW.thread_id);
    END`,
    `CREATE TRIGGER IF NOT EXISTS items_fts_ad AFTER DELETE ON items BEGIN
      DELETE FROM items_fts WHERE rowid = OLD.id;
    END`,
    `CREATE VIRTUAL TABLE IF NOT EXISTS thread_titles USING fts5(title, thread_id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2')`,
    `CREATE TRIGGER IF NOT EXISTS thread_titles_insert AFTER INSERT ON threads BEGIN
      INSERT INTO thread_titles(rowid, title, thread_id) VALUES (NEW.rowid, NEW.title, NEW.id);
    END`,
    `CREATE TRIGGER IF NOT EXISTS thread_titles_delete AFTER DELETE ON threads BEGIN
      DELETE FROM thread_titles WHERE rowid = OLD.rowid;
    END`,
    `CREATE TRIGGER IF NOT EXISTS thread_titles_update AFTER UPDATE OF title ON threads BEGIN
      UPDATE thread_titles SET title = NEW.title WHERE rowid = NEW.rowid;
    END`
  ];
}

export function up(dialect: SqlDialect) {
  return async (db: Kysely<unknown>): Promise<void> => {
    for (const statement of rawStatements(dialect)) {
      await sql.raw(statement).execute(db);
    }
  };
}
