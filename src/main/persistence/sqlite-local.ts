import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrationModules } from './migrations';
import { compileMigrationSteps, wrapSqliteDatabase } from './sqlite-dialect';

/**
 * Brings a SQLite app database up to date synchronously using Kysely `db.schema` migrations
 * in the original statement order.
 */
export function migrateDatabase(db: DatabaseSync): void {
  const statements = compileMigrationSteps(migrationModules);

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const statement of statements) {
      db.exec(statement);
    }

    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openLocalDatabase(path: string) {
  const db = openAppDb(path);
  return { db, appDb: wrapSqliteDatabase(db) };
}

/** Opens the app's SQLite database (WAL mode, foreign keys on) with the core schema applied. */
function openAppDb(path: string): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA foreign_keys = OFF');
    migrateDatabase(db);
    db.exec('PRAGMA foreign_keys = ON');
  } catch (error) {
    db.close();
    throw error;
  }

  return db;
}
