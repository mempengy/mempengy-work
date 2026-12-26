import type { Kysely } from 'kysely';

/** Portable Kysely `db.schema` migrations for the computer feature (SQLite + PostgreSQL). */
export const computerMigrations = {
  '001_init': {
    async up(db: Kysely<unknown>) {
      await db.schema
        .createTable('chat_access')
        .ifNotExists()
        .addColumn('thread_id', 'text', (col) => col.primaryKey())
        .addColumn('is_allowed', 'integer', (col) => col.notNull().defaultTo(0))
        .addColumn('apps', 'text', (col) => col.notNull().defaultTo('[]'))
        .execute();
    }
  }
};

/** The computer feature's own database: what each chat was allowed. Each step runs once, in order, and is never edited after release. */
export const COMPUTER_STEPS: readonly string[] = [
  `CREATE TABLE chat_access (
    thread_id TEXT PRIMARY KEY,
    is_allowed INTEGER NOT NULL DEFAULT 0,
    apps TEXT NOT NULL DEFAULT '[]'
  )`
];
