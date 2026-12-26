import type { Kysely } from 'kysely';

/** Portable Kysely `db.schema` migrations for the worker feature (SQLite + PostgreSQL). */
export const workerMigrations = {
  '001_init': {
    async up(db: Kysely<unknown>) {
      await db.schema
        .createTable('workers')
        .ifNotExists()
        .addColumn('thread_id', 'text', (col) => col.primaryKey())
        .addColumn('parent_thread_id', 'text', (col) => col.notNull())
        .addColumn('name', 'text', (col) => col.notNull())
        .addColumn('branch', 'text', (col) => col.notNull())
        .addColumn('path', 'text', (col) => col.notNull())
        .addColumn('base_commit', 'text', (col) => col.notNull())
        .addColumn('status', 'text', (col) => col.notNull())
        .addColumn('summary', 'text', (col) => col.notNull().defaultTo(''))
        .addColumn('notified', 'integer', (col) => col.notNull().defaultTo(0))
        .addColumn('created_at', 'bigint', (col) => col.notNull())
        .execute();

      await db.schema.createIndex('workers_parent').ifNotExists().on('workers').column('parent_thread_id').execute();
    }
  }
};

/** The workers' own database. Each step runs once, in order, and is never edited after release. */
export const WORKER_STEPS: readonly string[] = [
  `CREATE TABLE workers (
    thread_id TEXT PRIMARY KEY,
    parent_thread_id TEXT NOT NULL,
    name TEXT NOT NULL,
    branch TEXT NOT NULL,
    path TEXT NOT NULL,
    base_commit TEXT NOT NULL,
    status TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    notified INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX workers_parent ON workers (parent_thread_id)`
];
