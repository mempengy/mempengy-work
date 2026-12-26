import type { Compilable, Kysely } from 'kysely';
import { createSqliteCompilerDb } from '../../../src/feature-api/main';

function workerBuilders(db: Kysely<unknown>): Compilable<unknown>[] {
  return [
    db.schema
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
      .addColumn('created_at', 'bigint', (col) => col.notNull()),

    db.schema.createIndex('workers_parent').ifNotExists().on('workers').column('parent_thread_id')
  ];
}

/** Portable Kysely `db.schema` migrations for the worker feature (SQLite + PostgreSQL). */
export const workerMigrations = {
  '001_init': {
    async up(db: Kysely<unknown>) {
      for (const builder of workerBuilders(db)) {
        await (builder as unknown as { execute(): Promise<unknown> }).execute();
      }
    }
  }
};

/** Compiled SQLite DDL steps derived directly from `workerMigrations` (zero handwritten SQL). */
export const WORKER_STEPS: readonly string[] = workerBuilders(createSqliteCompilerDb()).map((builder) => builder.compile().sql);
