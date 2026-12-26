import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { Compilable, CompiledQuery, Kysely } from 'kysely';
import { createFeatureKysely } from '../persistence';

/**
 * Host-owned feature database abstraction backed by Kysely.
 * Features receive this interface instead of a raw `node:sqlite` `DatabaseSync` handle,
 * keeping `contrib/` free of SQLite driver imports and ready for PostgreSQL.
 */
export interface FeatureDb<Schema = unknown> {
  readonly kysely: Kysely<Schema>;
  all<Row>(query: Compilable<Row>): Row[];
  first<Row>(query: Compilable<Row>): Row | undefined;
  run(query: Compilable<unknown>): { changes: number; lastInsertRowid: number };
  transaction<T>(work: () => T): T;
  close(): void;
}

/** Wraps a feature's `DatabaseSync` connection into a `FeatureDb<Schema>` backed by Kysely. */
export function wrapFeatureDatabase<Schema = unknown>(raw: DatabaseSync): FeatureDb<Schema> {
  const kysely = createFeatureKysely<Schema>(raw);

  const all = <Row>(query: Compilable<Row>): Row[] => {
    const compiled: CompiledQuery<Row> = query.compile();
    const params = compiled.parameters.map((value) => (typeof value === 'boolean' ? (value ? 1 : 0) : value)) as SQLInputValue[];
    const rows = raw.prepare(compiled.sql).all(...params) as Row[];

    return rows.map((row) => ({ ...row }));
  };

  return {
    kysely,
    all,
    first: <Row>(query: Compilable<Row>): Row | undefined => all(query)[0],
    run: (query: Compilable<unknown>) => {
      const compiled = query.compile();
      const params = compiled.parameters.map((value) => (typeof value === 'boolean' ? (value ? 1 : 0) : value)) as SQLInputValue[];
      const result = raw.prepare(compiled.sql).run(...params);

      return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid ?? 0) };
    },
    transaction: <T>(work: () => T): T => {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const result = work();
        raw.exec('COMMIT');

        return result;
      } catch (error) {
        raw.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => raw.close()
  };
}

/**
 * Opens a feature's own database, with its migrations applied. `steps` are SQL, in order, and are never edited once released: a change
 * is a new step at the end. How far a file has got is kept in its `user_version`, so each step runs once, in a transaction of its own.
 * A file that is further along than `steps` was made by a newer build: it is refused instead of being read wrongly.
 */
export function openFeatureDatabase(path: string, steps: readonly string[]): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    const done = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
    if (done > steps.length) {
      throw new Error(`This database was made by a newer version (step ${done} of ${steps.length}).`);
    }

    steps.slice(done).forEach((step, offset) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(step);
        db.exec(`PRAGMA user_version = ${done + offset + 1}`);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    });
    db.exec('PRAGMA foreign_keys = ON');
  } catch (e) {
    db.close();
    throw e;
  }

  return db;
}
