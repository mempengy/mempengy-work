import type { Kysely } from 'kysely';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';
import type { SqlDialect } from './database';

export type MigrationMap = Record<string, Migration>;
export type MigrationFactory = (dialect: SqlDialect) => MigrationMap;

export const binaryColumnType = (dialect: SqlDialect) => dialect.binary;
export const autoIdColumn = (dialect: SqlDialect) => dialect.autoId;

/**
 * In-memory Kysely `MigrationProvider` so migrations are bundled directly into JS
 * (works inside Electron `app.asar` and standalone server binaries with no filesystem scan).
 */
export function inMemoryMigrationProvider(migrations: MigrationMap): MigrationProvider {
  return {
    async getMigrations(): Promise<MigrationMap> {
      return migrations;
    }
  };
}

export interface RunKyselyMigrationsOptions {
  /** Migration tracking table name (e.g. `kysely_migrations` for core, `kysely_migrations_worker` for a feature). */
  migrationTableName?: string;
  migrationTableSchema?: string;
  /** Lock table name used by Kysely's `Migrator` (PostgreSQL-safe). */
  migrationLockTableName?: string;
}

/**
 * Runs all pending Kysely `db.schema` migrations via Kysely's built-in `Migrator`.
 * Throws immediately if any migration fails so startup aborts cleanly.
 */
export async function runKyselyMigrations(db: Kysely<unknown>, migrations: MigrationMap, options: RunKyselyMigrationsOptions = {}): Promise<void> {
  const migrationTableName = options.migrationTableName ?? 'kysely_migrations';
  const migrationLockTableName = options.migrationLockTableName ?? `${migrationTableName}_lock`;

  const migrator = new Migrator({
    db,
    provider: inMemoryMigrationProvider(migrations),
    migrationTableName,
    migrationTableSchema: options.migrationTableSchema,
    migrationLockTableName
  });

  const { error, results } = await migrator.migrateToLatest();
  if (error) {
    const failed = results?.find((entry) => entry.status === 'Error');
    const name = failed ? ` (${failed.migrationName})` : '';
    throw new Error(`Migration failed${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
