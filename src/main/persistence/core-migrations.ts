import { sql, type Kysely } from 'kysely';
import type { SqlDialect } from './database';
import { autoIdColumn, binaryColumnType, type MigrationMap } from './migrator';

/**
 * Portable core database migrations written with Kysely `db.schema`.
 * Uses `bigint` for all epoch-ms timestamps (avoiding PostgreSQL 32-bit INTEGER overflow),
 * `autoIncrement()` for integer PKs (AUTOINCREMENT on SQLite, SERIAL on Postgres),
 * and `binaryColumnType(dialect)` (`blob` on SQLite, `bytea` on Postgres).
 */
export function buildCoreMigrations(dialect: SqlDialect): MigrationMap {
  const binaryType = binaryColumnType(dialect);
  const idColumn = autoIdColumn(dialect);

  return {
    '001_core_baseline': {
      async up(db: Kysely<unknown>) {
        await db.schema
          .createTable('workspaces')
          .ifNotExists()
          .addColumn('id', 'text', (col) => col.primaryKey())
          .addColumn('owner_id', 'text', (col) => col.notNull().defaultTo('local'))
          .addColumn('name', 'text', (col) => col.notNull())
          .addColumn('created_at', 'bigint', (col) => col.notNull())
          .execute();

        await db.schema
          .createTable('projects')
          .ifNotExists()
          .addColumn('id', 'text', (col) => col.primaryKey())
          .addColumn('owner_id', 'text', (col) => col.notNull().defaultTo('local'))
          .addColumn('workspace_id', 'text', (col) => col.notNull().references('workspaces.id').onDelete('cascade'))
          .addColumn('name', 'text', (col) => col.notNull())
          .addColumn('instructions', 'text', (col) => col.notNull().defaultTo(''))
          .addColumn('folder_path', 'text')
          .addColumn('extra_folders', 'text', (col) => col.notNull().defaultTo('[]'))
          .addColumn('mode', 'text', (col) => col.notNull().defaultTo('work'))
          .addColumn('allowed_commands', 'text', (col) => col.notNull().defaultTo('[]'))
          .addColumn('created_at', 'bigint', (col) => col.notNull())
          .execute();

        await db.schema
          .createTable('threads')
          .ifNotExists()
          .addColumn('id', 'text', (col) => col.primaryKey())
          .addColumn('owner_id', 'text', (col) => col.notNull().defaultTo('local'))
          .addColumn('title', 'text', (col) => col.notNull())
          .addColumn('title_source', 'text')
          .addColumn('kind', 'text')
          .addColumn('workspace', 'text')
          .addColumn('model', 'text', (col) => col.notNull())
          .addColumn('created_at', 'bigint', (col) => col.notNull())
          .addColumn('updated_at', 'bigint', (col) => col.notNull())
          .addColumn('project_id', 'text')
          .addColumn('parent_thread_id', 'text')
          .addColumn('workspace_id', 'text')
          .addColumn('mode', 'text', (col) => col.notNull().defaultTo('work'))
          .addColumn('plan', 'integer', (col) => col.notNull().defaultTo(0))
          .addColumn('permission', 'text')
          .addColumn('sandbox', 'integer')
          .execute();

        await db.schema.createIndex('threads_updated').ifNotExists().on('threads').column('updated_at').execute();
        await db.schema.createIndex('threads_owner').ifNotExists().on('threads').columns(['owner_id', 'updated_at']).execute();

        await db.schema
          .createTable('items')
          .ifNotExists()
          .addColumn('id', idColumn.type, (col) => idColumn.build(col))
          .addColumn('thread_id', 'text', (col) => col.notNull().references('threads.id').onDelete('cascade'))
          .addColumn('kind', 'text', (col) => col.notNull())
          .addColumn('json', 'text', (col) => col.notNull())
          .addColumn('at', 'bigint', (col) => col.notNull())
          .execute();

        await db.schema.createIndex('items_thread').ifNotExists().on('items').columns(['thread_id', 'id']).execute();

        await db.schema
          .createTable('thread_meta')
          .ifNotExists()
          .addColumn('thread_id', 'text', (col) => col.primaryKey().references('threads.id').onDelete('cascade'))
          .addColumn('queue', 'text')
          .addColumn('usage', 'text')
          .execute();

        await db.schema
          .createTable('chat_modes')
          .ifNotExists()
          .addColumn('thread_id', 'text', (col) => col.notNull().references('threads.id').onDelete('cascade'))
          .addColumn('feature', 'text', (col) => col.notNull())
          .addPrimaryKeyConstraint('chat_modes_pk', ['thread_id', 'feature'])
          .execute();

        await db.schema
          .createTable('side_chats')
          .ifNotExists()
          .addColumn('thread_id', 'text', (col) => col.primaryKey().references('threads.id').onDelete('cascade'))
          .addColumn('source_type', 'text', (col) => col.notNull())
          .addColumn('source_label', 'text', (col) => col.notNull())
          .addColumn('quote', 'text', (col) => col.notNull())
          .execute();

        await db.schema
          .createTable('blobs')
          .ifNotExists()
          .addColumn('key', 'text', (col) => col.primaryKey())
          .addColumn('owner_id', 'text', (col) => col.notNull().defaultTo('local'))
          .addColumn('content_type', 'text', (col) => col.notNull())
          .addColumn('filename', 'text')
          .addColumn('size', 'bigint', (col) => col.notNull())
          .addColumn('created_at', 'bigint', (col) => col.notNull())
          .execute();

        await db.schema
          .createTable('artifacts')
          .ifNotExists()
          .addColumn('id', idColumn.type, (col) => idColumn.build(col))
          .addColumn('owner_id', 'text', (col) => col.notNull().defaultTo('local'))
          .addColumn('thread_id', 'text', (col) => col.notNull().references('threads.id').onDelete('cascade'))
          .addColumn('title', 'text', (col) => col.notNull())
          .addColumn('markdown', 'text', (col) => col.notNull())
          .addColumn('version', 'integer', (col) => col.notNull())
          .addColumn('revision', 'integer', (col) => col.notNull().defaultTo(1))
          .addColumn('updated_at', 'bigint', (col) => col.notNull())
          .addColumn('user_edited', 'integer', (col) => col.notNull().defaultTo(0))
          .addColumn('kind', 'text', (col) => col.notNull().defaultTo('doc'))
          .addColumn('blob_key', 'text')
          .addColumn('format', 'text')
          .addColumn('actor', 'text', (col) => col.notNull().defaultTo('persona'))
          .addColumn('created_at', 'bigint')
          .addColumn('author', 'text')
          .addColumn('author_name', 'text')
          .addColumn('editor', 'text')
          .addColumn('editor_name', 'text')
          .execute();

        await db.schema.createIndex('artifacts_thread').ifNotExists().on('artifacts').columns(['thread_id', 'updated_at']).execute();

        await db.schema
          .createTable('artifact_versions')
          .ifNotExists()
          .addColumn('id', idColumn.type, (col) => idColumn.build(col))
          .addColumn('doc_id', 'integer', (col) => col.notNull().references('artifacts.id').onDelete('cascade'))
          .addColumn('version', 'integer', (col) => col.notNull())
          .addColumn('title', 'text', (col) => col.notNull())
          .addColumn('markdown', 'text', (col) => col.notNull())
          .addColumn('blob_key', 'text')
          .addColumn('at', 'bigint', (col) => col.notNull())
          .addColumn('actor', 'text', (col) => col.notNull().defaultTo('persona'))
          .execute();

        await db.schema.createIndex('artifact_versions_doc').ifNotExists().on('artifact_versions').columns(['doc_id', 'id']).execute();

        await db.schema
          .createTable('comments')
          .ifNotExists()
          .addColumn('id', idColumn.type, (col) => idColumn.build(col))
          .addColumn('owner_id', 'text', (col) => col.notNull().defaultTo('local'))
          .addColumn('thread_id', 'text', (col) => col.notNull().references('threads.id').onDelete('cascade'))
          .addColumn('parent_id', 'integer', (col) => col.references('comments.id').onDelete('cascade'))
          .addColumn('quote', 'text', (col) => col.notNull().defaultTo(''))
          .addColumn('anchor', 'text')
          .addColumn('original_quote', 'text')
          .addColumn('pin', 'text')
          .addColumn('block_ids', 'text')
          .addColumn('block_text', 'text')
          .addColumn('body', 'text', (col) => col.notNull())
          .addColumn('author', 'text', (col) => col.notNull())
          .addColumn('resolved', 'integer', (col) => col.notNull().defaultTo(0))
          .addColumn('created_at', 'bigint', (col) => col.notNull())
          .addColumn('doc_id', 'integer', (col) => col.notNull().defaultTo(0))
          .execute();

        await db.schema.createIndex('comments_thread').ifNotExists().on('comments').columns(['thread_id', 'id']).execute();

        await db.schema
          .createTable('lg_checkpoints')
          .ifNotExists()
          .addColumn('thread', 'text', (col) => col.notNull())
          .addColumn('ns', 'text', (col) => col.notNull())
          .addColumn('id', 'text', (col) => col.notNull())
          .addColumn('checkpoint', binaryType, (col) => col.notNull())
          .addColumn('metadata', binaryType, (col) => col.notNull())
          .addColumn('parent', 'text')
          .addPrimaryKeyConstraint('lg_checkpoints_pk', ['thread', 'ns', 'id'])
          .execute();

        await db.schema
          .createTable('lg_writes')
          .ifNotExists()
          .addColumn('thread', 'text', (col) => col.notNull())
          .addColumn('ns', 'text', (col) => col.notNull())
          .addColumn('checkpoint_id', 'text', (col) => col.notNull())
          .addColumn('task_id', 'text', (col) => col.notNull())
          .addColumn('idx', 'integer', (col) => col.notNull())
          .addColumn('channel', 'text', (col) => col.notNull())
          .addColumn('value', binaryType, (col) => col.notNull())
          .addColumn('path', 'text', (col) => col.notNull())
          .addPrimaryKeyConstraint('lg_writes_pk', ['thread', 'ns', 'checkpoint_id', 'task_id', 'idx'])
          .execute();

        await db.schema
          .createTable('token_usage')
          .ifNotExists()
          .addColumn('id', idColumn.type, (col) => idColumn.build(col))
          .addColumn('owner_id', 'text', (col) => col.notNull().defaultTo('local'))
          .addColumn('at', 'bigint', (col) => col.notNull())
          .addColumn('thread_id', 'text')
          .addColumn('provider', 'text', (col) => col.notNull())
          .addColumn('model', 'text', (col) => col.notNull())
          .addColumn('input', 'bigint', (col) => col.notNull())
          .addColumn('output', 'bigint', (col) => col.notNull())
          .addColumn('cache_read', 'bigint', (col) => col.notNull())
          .addColumn('cache_write', 'bigint', (col) => col.notNull())
          .addColumn('reported', 'integer', (col) => col.notNull())
          .execute();

        await db.schema.createIndex('token_usage_at').ifNotExists().on('token_usage').column('at').execute();
        await db.schema.createIndex('token_usage_thread').ifNotExists().on('token_usage').column('thread_id').execute();

        await db.schema
          .createTable('doc_blocks')
          .ifNotExists()
          .addColumn('id', 'text', (col) => col.primaryKey())
          .addColumn('artifact_id', 'integer', (col) => col.notNull().references('artifacts.id').onDelete('cascade'))
          .addColumn('position', 'text', (col) => col.notNull())
          .addColumn('text', 'text', (col) => col.notNull())
          .addColumn('tight', 'integer', (col) => col.notNull().defaultTo(0))
          .addColumn('changed_in', 'integer', (col) => col.notNull().defaultTo(1))
          .execute();

        await db.schema.createIndex('doc_blocks_artifact').ifNotExists().on('doc_blocks').columns(['artifact_id', 'position']).execute();

        await db.schema
          .createTable('doc_block_versions')
          .ifNotExists()
          .addColumn('id', idColumn.type, (col) => idColumn.build(col))
          .addColumn('version_id', 'integer', (col) => col.notNull().references('artifact_versions.id').onDelete('cascade'))
          .addColumn('block_id', 'text', (col) => col.notNull())
          .addColumn('position', 'integer', (col) => col.notNull())
          .addColumn('text', 'text', (col) => col.notNull())
          .addColumn('tight', 'integer', (col) => col.notNull().defaultTo(0))
          .execute();

        await db.schema.createIndex('doc_block_versions_version').ifNotExists().on('doc_block_versions').columns(['version_id', 'position']).execute();

        await db.schema
          .createTable('artifact_claim_waits')
          .ifNotExists()
          .addColumn('id', idColumn.type, (col) => idColumn.build(col))
          .addColumn('artifact_id', 'integer', (col) => col.notNull().references('artifacts.id').onDelete('cascade'))
          .addColumn('part', 'text', (col) => col.notNull())
          .addColumn('block_id', 'text', (col) => col.notNull().defaultTo(''))
          .addColumn('actor', 'text', (col) => col.notNull())
          .execute();

        await db.schema
          .createIndex('artifact_claim_waits_place')
          .ifNotExists()
          .unique()
          .on('artifact_claim_waits')
          .columns(['artifact_id', 'actor', 'part', 'block_id'])
          .execute();

        await db.schema
          .createTable('artifact_claims')
          .ifNotExists()
          .addColumn('id', idColumn.type, (col) => idColumn.build(col))
          .addColumn('artifact_id', 'integer', (col) => col.notNull().references('artifacts.id').onDelete('cascade'))
          .addColumn('part', 'text', (col) => col.notNull())
          .addColumn('block_id', 'text', (col) => col.notNull().defaultTo(''))
          .addColumn('actor', 'text', (col) => col.notNull())
          .addColumn('expires_at', 'bigint', (col) => col.notNull())
          .execute();

        await db.schema
          .createIndex('artifact_claims_block')
          .ifNotExists()
          .unique()
          .on('artifact_claims')
          .columns(['artifact_id', 'part', 'block_id'])
          .execute();
      }
    },

    '002_search_indexes': {
      async up(db: Kysely<unknown>) {
        if (dialect === 'postgres') {
          await sql`CREATE INDEX IF NOT EXISTS artifacts_fts_idx ON artifacts USING gin (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(markdown, '')))`.execute(
            db
          );
          await sql`CREATE INDEX IF NOT EXISTS thread_titles_fts_idx ON threads USING gin (to_tsvector('english', coalesce(title, '')))`.execute(db);

          return;
        }

        // SQLite FTS5 virtual tables and triggers.
        await sql`CREATE VIRTUAL TABLE IF NOT EXISTS artifacts_fts USING fts5(title, body, tokenize = 'unicode61 remove_diacritics 2')`.execute(db);
        await sql`
          CREATE TRIGGER IF NOT EXISTS artifacts_fts_ai AFTER INSERT ON artifacts BEGIN
            INSERT INTO artifacts_fts (rowid, title, body)
            VALUES (NEW.id, NEW.title, CASE WHEN NEW.kind IN ('doc', 'file') THEN NEW.markdown ELSE '' END);
          END
        `.execute(db);
        await sql`
          CREATE TRIGGER IF NOT EXISTS artifacts_fts_au AFTER UPDATE OF title, markdown, kind ON artifacts
          WHEN (OLD.title IS NOT NEW.title OR OLD.markdown IS NOT NEW.markdown OR OLD.kind IS NOT NEW.kind) BEGIN
            DELETE FROM artifacts_fts WHERE rowid = OLD.id;
            INSERT INTO artifacts_fts (rowid, title, body)
            VALUES (NEW.id, NEW.title, CASE WHEN NEW.kind IN ('doc', 'file') THEN NEW.markdown ELSE '' END);
          END
        `.execute(db);
        await sql`
          CREATE TRIGGER IF NOT EXISTS artifacts_fts_ad AFTER DELETE ON artifacts BEGIN
            DELETE FROM artifacts_fts WHERE rowid = OLD.id;
          END
        `.execute(db);

        await sql`CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(text, thread_id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2')`.execute(db);
        await sql`
          CREATE TRIGGER IF NOT EXISTS items_fts_ai AFTER INSERT ON items
          WHEN (NEW.kind = 'user' OR (NEW.kind = 'event' AND json_extract(NEW.json, '$.type') = 'token' AND json_array_length(json_extract(NEW.json, '$.ns')) = 0)) BEGIN
            INSERT INTO items_fts (rowid, text, thread_id) VALUES (NEW.id, json_extract(NEW.json, '$.text'), NEW.thread_id);
          END
        `.execute(db);
        await sql`
          CREATE TRIGGER IF NOT EXISTS items_fts_ad AFTER DELETE ON items BEGIN
            DELETE FROM items_fts WHERE rowid = OLD.id;
          END
        `.execute(db);

        await sql`CREATE VIRTUAL TABLE IF NOT EXISTS thread_titles USING fts5(title, thread_id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2')`.execute(db);
        await sql`
          CREATE TRIGGER IF NOT EXISTS thread_titles_insert AFTER INSERT ON threads BEGIN
            INSERT INTO thread_titles(rowid, title, thread_id) VALUES (NEW.rowid, NEW.title, NEW.id);
          END
        `.execute(db);
        await sql`
          CREATE TRIGGER IF NOT EXISTS thread_titles_delete AFTER DELETE ON threads BEGIN
            DELETE FROM thread_titles WHERE rowid = OLD.rowid;
          END
        `.execute(db);
        await sql`
          CREATE TRIGGER IF NOT EXISTS thread_titles_update AFTER UPDATE OF title ON threads BEGIN
            UPDATE thread_titles SET title = NEW.title WHERE rowid = NEW.rowid;
          END
        `.execute(db);
      }
    }
  };
}
