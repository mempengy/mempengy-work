import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Kysely, sql } from 'kysely';
import { createFeatureDb, type FeatureDb, type FeatureMigrations, type OpenFeatureDatabase } from '../contrib-host/feature-database';
import { compileMigrationSteps, NodeSqliteDialect } from './sqlite-dialect';

/** Wraps a feature's `DatabaseSync` connection into a `FeatureDb<Schema>` backed by Kysely. */
export function wrapFeatureDatabase<Schema = unknown>(raw: DatabaseSync): FeatureDb<Schema> {
  return createFeatureDb(new Kysely<Schema>({ dialect: new NodeSqliteDialect(raw) }));
}

/** Preserve the statement-based version counter in existing feature files. */
export async function openFeatureDatabase<Schema = unknown>(path: string, migrations: FeatureMigrations): Promise<FeatureDb<Schema>> {
  const steps = migrations.flatMap((step) => (typeof step === 'string' ? [step] : compileMigrationSteps([step])));
  mkdirSync(dirname(path), { recursive: true });
  const db = wrapFeatureDatabase<Schema>(new DatabaseSync(path));
  try {
    await sql`PRAGMA journal_mode = WAL`.execute(db.kysely);
    await sql`PRAGMA foreign_keys = ON`.execute(db.kysely);
    // Recheck under the write lock so concurrent opens cannot replay a step.
    for (;;) {
      const complete = await db.transaction(async (tx) => {
        const version = await sql<{ user_version: number }>`PRAGMA user_version`.execute(tx);
        const done = version.rows[0].user_version;
        if (done > steps.length) {
          throw new Error(`This database was made by a newer version (step ${done} of ${steps.length}).`);
        }

        if (done === steps.length) {
          return true;
        }

        await sql.raw(steps[done]).execute(tx);
        await sql.raw(`PRAGMA user_version = ${done + 1}`).execute(tx);

        return false;
      });
      if (complete) {
        return db;
      }
    }
  } catch (error) {
    await db.close();
    throw error;
  }
}

export function localFeatureDatabases(directory: string): OpenFeatureDatabase {
  return (id, migrations) => openFeatureDatabase(join(directory, id, 'feature.db'), migrations);
}
