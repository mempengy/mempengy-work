import type { Kysely } from 'kysely';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';
import type { NamedMigrations } from './contracts/migration';
import type { SchemaCompiler } from './contracts/rdbms';

export type MigrationMap = Record<string, Migration>;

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

export interface RunMigrationsOptions {
  /** Migration tracking table name (e.g. `migrations_threads`, `migrations_worker`). */
  migrationTableName?: string;
  migrationTableSchema?: string;
  /** Lock table name used by Kysely's `Migrator` (PostgreSQL-safe). */
  migrationLockTableName?: string;
}

/** Converts DB-agnostic `NamedMigrations` into a Kysely `MigrationMap` bound to the active provider's `SchemaCompiler`. */
export function compileNamedMigrations(migrations: NamedMigrations, compiler: SchemaCompiler): MigrationMap {
  const compiled: MigrationMap = {};
  for (const [name, file] of Object.entries(migrations)) {
    compiled[name] = {
      up: async (db) => {
        await file.up(compiler.createMigrationBuilder(db));
      },
      ...(file.down
        ? {
            down: async (db) => {
              await file.down!(compiler.createMigrationBuilder(db));
            }
          }
        : {})
    };
  }

  return compiled;
}

/**
 * Runs all pending DB-agnostic migrations via Kysely's built-in `Migrator`.
 * Throws immediately if any migration fails so startup aborts cleanly.
 */
export async function runNamedMigrations(
  db: Kysely<unknown>,
  migrations: NamedMigrations,
  compiler: SchemaCompiler,
  options: RunMigrationsOptions = {}
): Promise<void> {
  const migrationTableName = options.migrationTableName ?? 'kysely_migrations';
  const migrationLockTableName = options.migrationLockTableName ?? `${migrationTableName}_lock`;
  const compiled = compileNamedMigrations(migrations, compiler);

  const migrator = new Migrator({
    db,
    provider: inMemoryMigrationProvider(compiled),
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
