import { DatabaseSync } from 'node:sqlite';
import { CORE_SCHEMA_STEPS } from './persistence/schema-steps';
import { stepSql } from './persistence/database';
import { execRawSqlite } from './persistence/sqlite-dialect';

const MIGRATIONS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS _feature_migrations (
  feature_id TEXT NOT NULL,
  step INTEGER NOT NULL,
  applied_at INTEGER NOT NULL,
  PRIMARY KEY (feature_id, step)
)`;

/**
 * Brings a SQLite app database up to date using the portable Kysely `CORE_SCHEMA_STEPS` (fresh-install schema, no Drizzle).
 * Each step runs once inside a transaction tracked in `_feature_migrations` under namespace `'core'`.
 */
export function migrateDatabase(db: DatabaseSync): void {
  execRawSqlite(db, MIGRATIONS_TABLE_DDL);
  const row = db.prepare("SELECT MAX(step) AS max_step FROM _feature_migrations WHERE feature_id = 'core'").get() as { max_step: number | null } | undefined;
  const done = Number(row?.max_step ?? 0);
  if (done > CORE_SCHEMA_STEPS.length) {
    throw new Error(`Database namespace "core" is at step ${done}, newer than supported step ${CORE_SCHEMA_STEPS.length}.`);
  }

  const insert = db.prepare("INSERT INTO _feature_migrations (feature_id, step, applied_at) VALUES ('core', ?, ?)");
  for (let i = done; i < CORE_SCHEMA_STEPS.length; i++) {
    const ddl = stepSql(CORE_SCHEMA_STEPS[i], 'sqlite');
    db.exec('BEGIN IMMEDIATE');
    try {
      execRawSqlite(db, ddl);
      insert.run(i + 1, Date.now());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}

/** Opens the app's SQLite database, up to date. Whoever opens it passes it to the stores, and closes it. */
export function openAppDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = OFF');
  migrateDatabase(db);
  db.exec('PRAGMA foreign_keys = ON');

  return db;
}
