import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Kysely } from 'kysely';
import { createFeatureDb, type FeatureDb, type OpenFeatureDatabase } from '../../../contracts/rdbms';
import type { NamedMigrations } from '../../../contracts/migration';
import { runNamedMigrations } from '../../../migrator';
import { sqliteCompiler } from './capabilities';
import { NodeSqliteDialect } from './dialect';

/** Opens a single SQLite database file for a contrib feature and runs its named migrations via Kysely Migrator. */
export async function openSqliteFeatureDatabase<Schema = unknown>(path: string, migrations: NamedMigrations): Promise<FeatureDb<Schema>> {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }

  const raw = new DatabaseSync(path);
  const kysely = new Kysely<Schema>({ dialect: new NodeSqliteDialect(raw) });
  try {
    raw.exec('PRAGMA journal_mode = WAL');
    raw.exec('PRAGMA foreign_keys = ON');
    await runNamedMigrations(kysely as unknown as Kysely<unknown>, migrations, sqliteCompiler);

    return createFeatureDb(kysely);
  } catch (error) {
    await kysely.destroy();
    throw error;
  }
}

export function createSqliteFeatureOpener(directory?: string): OpenFeatureDatabase {
  return (featureId, migrations) => {
    const path = directory ? join(directory, featureId, 'feature.db') : ':memory:';

    return openSqliteFeatureDatabase(path, migrations);
  };
}
