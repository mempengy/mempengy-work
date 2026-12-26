// Central in-memory database fixture for unit tests.
// Tests import from here instead of a specific DB driver so the test backend stays swappable.
import { DatabaseSync } from 'node:sqlite';
import { compileMigrationSteps, wrapSqliteDatabase } from '../../src/main/persistence/sqlite-dialect';
import { localFeatureDatabases, wrapFeatureDatabase } from '../../src/main/persistence/sqlite-features';
import { migrateDatabase, openLocalDatabase } from '../../src/main/persistence/sqlite-local';

export type TestDb = DatabaseSync;

/** Creates a raw in-memory (or file-backed) test database fixture. */
export function createTestDb(path = ':memory:'): TestDb {
  return new DatabaseSync(path);
}

/** Creates a migrated test database fixture returning `{ db, appDb }`. */
export function openTestDb(path = ':memory:') {
  return openLocalDatabase(path);
}

/** Creates an in-memory migrated `FeatureDb<Schema>` fixture for a feature's migrations. */
export function openFeatureFixture<Schema = unknown>(modules: Parameters<typeof compileMigrationSteps>[0]) {
  const raw = new DatabaseSync(':memory:');
  for (const step of compileMigrationSteps(modules)) {
    raw.exec(step);
  }

  return { raw, db: wrapFeatureDatabase<Schema>(raw) };
}

export { localFeatureDatabases as openFeatureDatabases, migrateDatabase, wrapFeatureDatabase, wrapSqliteDatabase as wrapTestDb };
