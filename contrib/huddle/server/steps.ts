import type { Compilable, Kysely } from 'kysely';
import { autoIdColumn, createSqliteCompilerDb, type SqlDialect } from '../../../src/feature-api/main';

function huddleBuilders(db: Kysely<unknown>, dialect: SqlDialect): Compilable<unknown>[] {
  const idColumn = autoIdColumn(dialect);

  return [
    db.schema
      .createTable('huddles')
      .ifNotExists()
      .addColumn('id', 'text', (col) => col.primaryKey().notNull())
      .addColumn('thread_id', 'text', (col) => col.notNull())
      .addColumn('status', 'text', (col) => col.notNull())
      .addColumn('goal', 'text', (col) => col.notNull().defaultTo(''))
      .addColumn('budget_tokens', 'bigint', (col) => col.notNull())
      .addColumn('started_at', 'bigint', (col) => col.notNull())
      .addColumn('ended_at', 'bigint')
      .addColumn('summary', 'text', (col) => col.notNull().defaultTo('')),

    db.schema.createIndex('huddles_thread').ifNotExists().on('huddles').column('thread_id'),

    db.schema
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
      .addColumn('created_at', 'bigint', (col) => col.notNull()),

    db.schema.createIndex('huddle_members_huddle').ifNotExists().on('huddle_members').column('huddle_id'),

    db.schema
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
      .addColumn('created_at', 'bigint', (col) => col.notNull()),

    db.schema.createIndex('huddle_messages_huddle').ifNotExists().on('huddle_messages').column('huddle_id'),

    db.schema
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
      .addColumn('created_at', 'bigint', (col) => col.notNull()),

    db.schema.createIndex('huddle_questions_huddle').ifNotExists().on('huddle_questions').columns(['huddle_id', 'status']),

    db.schema
      .createTable('huddle_inbox')
      .ifNotExists()
      .addColumn('id', idColumn.type, (col) => idColumn.build(col))
      .addColumn('recipient', 'text', (col) => col.notNull())
      .addColumn('message_id', 'integer', (col) => col.notNull().references('huddle_messages.id').onDelete('cascade'))
      .addColumn('delivered', 'integer', (col) => col.notNull().defaultTo(0)),

    db.schema.createIndex('huddle_inbox_recipient').ifNotExists().on('huddle_inbox').columns(['recipient', 'delivered']),

    db.schema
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
      .addColumn('created_at', 'bigint', (col) => col.notNull()),

    db.schema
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
      .addColumn('created_at', 'bigint', (col) => col.notNull()),

    db.schema.createIndex('chat_hats_thread').ifNotExists().on('chat_hats').column('thread_id'),

    db.schema
      .createTable('huddle_teams')
      .ifNotExists()
      .addColumn('id', 'text', (col) => col.primaryKey().notNull())
      .addColumn('name', 'text', (col) => col.notNull())
      .addColumn('hat_ids', 'text', (col) => col.notNull())
      .addColumn('created_at', 'bigint', (col) => col.notNull()),

    db.schema
      .createTable('huddle_focus')
      .ifNotExists()
      .addColumn('thread_id', 'text', (col) => col.primaryKey().notNull())
      .addColumn('hat_id', 'text', (col) => col.notNull())
  ];
}

/** Portable Kysely `db.schema` migrations for Huddle (SQLite + PostgreSQL). */
export function buildHuddleMigrations(dialect: SqlDialect) {
  return {
    '001_init': {
      async up(db: Kysely<unknown>) {
        for (const builder of huddleBuilders(db, dialect)) {
          await (builder as unknown as { execute(): Promise<unknown> }).execute();
        }
      }
    }
  };
}

export const huddleMigrations = buildHuddleMigrations('sqlite');

/** Compiled SQLite DDL steps derived directly from `huddleMigrations` (zero handwritten SQL). */
export const HUDDLE_STEPS: readonly string[] = huddleBuilders(createSqliteCompilerDb(), 'sqlite').map((builder) => builder.compile().sql);
