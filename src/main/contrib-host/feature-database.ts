import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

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
