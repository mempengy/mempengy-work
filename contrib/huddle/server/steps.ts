import type { Kysely } from 'kysely';
import { autoIdColumn, type SqlDialect } from '../../../src/feature-api/main';

/**
 * Portable Kysely `db.schema` migrations for Huddle (SQLite + PostgreSQL).
 * Uses `autoIdColumn(dialect)` for integer PKs (`AUTOINCREMENT` on SQLite, `SERIAL` on Postgres)
 * and `bigint` for all epoch-ms timestamps.
 */
export function buildHuddleMigrations(dialect: SqlDialect) {
  const idColumn = autoIdColumn(dialect);

  return {
    '001_init': {
      async up(db: Kysely<unknown>) {
      await db.schema
        .createTable('huddles')
        .ifNotExists()
        .addColumn('id', 'text', (col) => col.primaryKey().notNull())
        .addColumn('thread_id', 'text', (col) => col.notNull())
        .addColumn('status', 'text', (col) => col.notNull())
        .addColumn('goal', 'text', (col) => col.notNull().defaultTo(''))
        .addColumn('budget_tokens', 'bigint', (col) => col.notNull())
        .addColumn('started_at', 'bigint', (col) => col.notNull())
        .addColumn('ended_at', 'bigint')
        .addColumn('summary', 'text', (col) => col.notNull().defaultTo(''))
        .execute();

      await db.schema.createIndex('huddles_thread').ifNotExists().on('huddles').column('thread_id').execute();

      await db.schema
        .createTable('huddle_members')
        .ifNotExists()
        .addColumn('thread_id', 'text', (col) => col.primaryKey().notNull())
        .addColumn('huddle_id', 'text', (col) => col.notNull().references('huddles.id').onDelete('cascade'))
        .addColumn('hat_id', 'text', (col) => col.notNull())
        .addColumn('name', 'text', (col) => col.notNull())
        .addColumn('status', 'text', (col) => col.notNull())
        .addColumn('note', 'text', (col) => col.notNull().defaultTo(''))
        .addColumn('on_call', 'integer', (col) => col.notNull().defaultTo(0))
        .addColumn('assumptions', 'text', (col) => col.notNull().defaultTo('[]'))
        .addColumn('created_at', 'bigint', (col) => col.notNull())
        .execute();

      await db.schema.createIndex('huddle_members_huddle').ifNotExists().on('huddle_members').column('huddle_id').execute();

      await db.schema
        .createTable('huddle_messages')
        .ifNotExists()
        .addColumn('id', idColumn.type, (col) => idColumn.build(col))
        .addColumn('huddle_id', 'text', (col) => col.notNull().references('huddles.id').onDelete('cascade'))
        .addColumn('from', 'text', (col) => col.notNull())
        .addColumn('to', 'text')
        .addColumn('root_id', 'integer')
        .addColumn('artifact_id', 'integer')
        .addColumn('comment_id', 'integer')
        .addColumn('quote', 'text', (col) => col.notNull().defaultTo(''))
        .addColumn('body', 'text', (col) => col.notNull())
        .addColumn('depth', 'integer', (col) => col.notNull().defaultTo(0))
        .addColumn('created_at', 'bigint', (col) => col.notNull())
        .execute();

      await db.schema.createIndex('huddle_messages_huddle').ifNotExists().on('huddle_messages').column('huddle_id').execute();

      await db.schema
        .createTable('huddle_questions')
        .ifNotExists()
        .addColumn('id', idColumn.type, (col) => idColumn.build(col))
        .addColumn('huddle_id', 'text', (col) => col.notNull().references('huddles.id').onDelete('cascade'))
        .addColumn('asked_by', 'text', (col) => col.notNull())
        .addColumn('message_id', 'integer', (col) => col.notNull())
        .addColumn('header', 'text', (col) => col.notNull().defaultTo(''))
        .addColumn('question', 'text', (col) => col.notNull())
        .addColumn('options', 'text', (col) => col.notNull())
        .addColumn('recommendation', 'text', (col) => col.notNull().defaultTo(''))
        .addColumn('why', 'text', (col) => col.notNull().defaultTo(''))
        .addColumn('status', 'text', (col) => col.notNull().defaultTo('open'))
        .addColumn('answer', 'text', (col) => col.notNull().defaultTo(''))
        .addColumn('created_at', 'bigint', (col) => col.notNull())
        .execute();

      await db.schema.createIndex('huddle_questions_huddle').ifNotExists().on('huddle_questions').columns(['huddle_id', 'status']).execute();

      await db.schema
        .createTable('huddle_inbox')
        .ifNotExists()
        .addColumn('id', idColumn.type, (col) => idColumn.build(col))
        .addColumn('recipient', 'text', (col) => col.notNull())
        .addColumn('message_id', 'integer', (col) => col.notNull().references('huddle_messages.id').onDelete('cascade'))
        .addColumn('delivered', 'integer', (col) => col.notNull().defaultTo(0))
        .execute();

      await db.schema.createIndex('huddle_inbox_recipient').ifNotExists().on('huddle_inbox').columns(['recipient', 'delivered']).execute();

      await db.schema
        .createTable('hats')
        .ifNotExists()
        .addColumn('id', 'text', (col) => col.primaryKey().notNull())
        .addColumn('name', 'text', (col) => col.notNull())
        .addColumn('initials', 'text', (col) => col.notNull())
        .addColumn('color', 'integer', (col) => col.notNull())
        .addColumn('short', 'text', (col) => col.notNull().defaultTo(''))
        .addColumn('prompt', 'text', (col) => col.notNull())
        .addColumn('avatar', 'text')
        .addColumn('model', 'text')
        .addColumn('created_at', 'bigint', (col) => col.notNull())
        .execute();

      await db.schema
        .createTable('chat_hats')
        .ifNotExists()
        .addColumn('id', 'text', (col) => col.primaryKey().notNull())
        .addColumn('thread_id', 'text', (col) => col.notNull())
        .addColumn('name', 'text', (col) => col.notNull())
        .addColumn('initials', 'text', (col) => col.notNull())
        .addColumn('color', 'integer', (col) => col.notNull())
        .addColumn('short', 'text', (col) => col.notNull().defaultTo(''))
        .addColumn('prompt', 'text', (col) => col.notNull())
        .addColumn('avatar', 'text')
        .addColumn('created_at', 'bigint', (col) => col.notNull())
        .execute();

      await db.schema.createIndex('chat_hats_thread').ifNotExists().on('chat_hats').column('thread_id').execute();

      await db.schema
        .createTable('huddle_teams')
        .ifNotExists()
        .addColumn('id', 'text', (col) => col.primaryKey().notNull())
        .addColumn('name', 'text', (col) => col.notNull())
        .addColumn('hat_ids', 'text', (col) => col.notNull())
        .addColumn('created_at', 'bigint', (col) => col.notNull())
        .execute();

      await db.schema
        .createTable('huddle_focus')
        .ifNotExists()
        .addColumn('thread_id', 'text', (col) => col.primaryKey().notNull())
        .addColumn('hat_id', 'text', (col) => col.notNull())
        .execute();
      }
    }
  };
}

export const huddleMigrations = buildHuddleMigrations('sqlite');

/**
 * The huddle's database, one step at a time. A released step is never edited: a change is a new step at the end.
 */
export const HUDDLE_STEPS: readonly string[] = [
  `CREATE TABLE huddles (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL,
    status TEXT NOT NULL,
    goal TEXT NOT NULL DEFAULT '',
    budget_tokens INTEGER NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    summary TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX huddles_thread ON huddles (thread_id);
  CREATE TABLE huddle_members (
    thread_id TEXT PRIMARY KEY NOT NULL,
    huddle_id TEXT NOT NULL REFERENCES huddles (id) ON DELETE CASCADE,
    hat_id TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    on_call INTEGER NOT NULL DEFAULT 0,
    assumptions TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX huddle_members_huddle ON huddle_members (huddle_id);
  CREATE TABLE huddle_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    huddle_id TEXT NOT NULL REFERENCES huddles (id) ON DELETE CASCADE,
    "from" TEXT NOT NULL,
    "to" TEXT,
    root_id INTEGER,
    artifact_id INTEGER,
    comment_id INTEGER,
    quote TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    depth INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX huddle_messages_huddle ON huddle_messages (huddle_id);
  CREATE TABLE huddle_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    huddle_id TEXT NOT NULL REFERENCES huddles (id) ON DELETE CASCADE,
    asked_by TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    header TEXT NOT NULL DEFAULT '',
    question TEXT NOT NULL,
    options TEXT NOT NULL,
    recommendation TEXT NOT NULL DEFAULT '',
    why TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    answer TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX huddle_questions_huddle ON huddle_questions (huddle_id, status);
  CREATE TABLE huddle_inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    recipient TEXT NOT NULL,
    message_id INTEGER NOT NULL REFERENCES huddle_messages (id) ON DELETE CASCADE,
    delivered INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX huddle_inbox_recipient ON huddle_inbox (recipient, delivered);
  CREATE TABLE hats (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    initials TEXT NOT NULL,
    color INTEGER NOT NULL,
    short TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL,
    avatar TEXT,
    model TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE chat_hats (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL,
    name TEXT NOT NULL,
    initials TEXT NOT NULL,
    color INTEGER NOT NULL,
    short TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL,
    avatar TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX chat_hats_thread ON chat_hats (thread_id);
  CREATE TABLE huddle_teams (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    hat_ids TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE huddle_focus (
    thread_id TEXT PRIMARY KEY NOT NULL,
    hat_id TEXT NOT NULL
  )`
];
