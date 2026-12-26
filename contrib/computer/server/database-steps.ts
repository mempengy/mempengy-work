import type { Compilable, Kysely } from 'kysely';
import { createSqliteCompilerDb } from '../../../src/feature-api/main';

function computerBuilders(db: Kysely<unknown>): Compilable<unknown>[] {
  return [
    db.schema
      .createTable('chat_access')
      .ifNotExists()
      .addColumn('thread_id', 'text', (col) => col.primaryKey())
      .addColumn('is_allowed', 'integer', (col) => col.notNull().defaultTo(0))
      .addColumn('apps', 'text', (col) => col.notNull().defaultTo('[]'))
  ];
}

/** Portable Kysely `db.schema` migrations for the computer feature (SQLite + PostgreSQL). */
export const computerMigrations = {
  '001_init': {
    async up(db: Kysely<unknown>) {
      for (const builder of computerBuilders(db)) {
        await (builder as unknown as { execute(): Promise<unknown> }).execute();
      }
    }
  }
};

/** Compiled SQLite DDL steps derived directly from `computerMigrations` (zero handwritten SQL). */
export const COMPUTER_STEPS: readonly string[] = computerBuilders(createSqliteCompilerDb()).map((builder) => builder.compile().sql);
