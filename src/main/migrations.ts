import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { compiledSqliteSteps } from './persistence/migrations';
import { execRawSqlite } from './persistence/sqlite-dialect';

/**
 * Brings a SQLite app database up to date synchronously using Kysely `db.schema` migrations
 * compiled via `SqliteQueryCompiler`.
 */
export function migrateDatabase(db: DatabaseSync): void {
  const statements = compiledSqliteSteps();

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const statement of statements) {
      execRawSqlite(db, statement);
    }

    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Opens the app's SQLite database (WAL mode, foreign keys on) with the core schema applied. */
export function openAppDb(path: string): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  execRawSqlite(db, 'PRAGMA journal_mode = WAL');
  execRawSqlite(db, 'PRAGMA foreign_keys = OFF');
  migrateDatabase(db);
  execRawSqlite(db, 'PRAGMA foreign_keys = ON');

  return db;
}
