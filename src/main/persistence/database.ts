import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Kysely, sql } from 'kysely';
import type { AppDatabase } from './schema';
import { buildMigrations as buildCoreMigrations } from './migrations';
import { runKyselyMigrations } from './migrator';
import { NodeSqliteDialect, execRawSqlite } from './sqlite-dialect';

export type AppDb = Kysely<AppDatabase>;
export type SqlDialect = 'sqlite' | 'postgres';
export type MigrationStep = string | { sqlite: string; postgres: string };

async function ensureMigrationsTable(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('_feature_migrations')
    .ifNotExists()
    .addColumn('feature_id', 'text', (col) => col.notNull())
    .addColumn('step', 'integer', (col) => col.notNull())
    .addColumn('applied_at', 'bigint', (col) => col.notNull())
    .addPrimaryKeyConstraint('_feature_migrations_pk', ['feature_id', 'step'])
    .execute();
}

/** Resolves a portable migration step to SQL for the active dialect. */
export function stepSql(step: MigrationStep, dialect: SqlDialect): string {
  return typeof step === 'string' ? step : step[dialect];
}

/** Tracks which dialect a Kysely instance uses and its raw exec helper for DDL migrations. */
const DIALECT_META = new WeakMap<Kysely<unknown>, { dialect: SqlDialect; execRaw: (rawSql: string) => Promise<void> }>();

export function dialectOf(db: Kysely<unknown>): SqlDialect {
  return DIALECT_META.get(db)?.dialect ?? 'sqlite';
}

export function registerDialectMeta(db: Kysely<unknown>, dialect: SqlDialect, execRaw: (rawSql: string) => Promise<void>): void {
  DIALECT_META.set(db, { dialect, execRaw });
}

/**
 * Applies ordered migration steps once per namespace using `_feature_migrations`.
 * Refuses databases ahead of `steps.length` so newer schemas are never misread by older builds.
 */
export async function runMigrations(db: Kysely<unknown>, steps: readonly MigrationStep[], namespace: string): Promise<void> {
  const meta = DIALECT_META.get(db);
  if (!meta) {
    throw new Error(`Database dialect metadata missing for namespace "${namespace}".`);
  }

  await ensureMigrationsTable(db);

  const row = await sql<{ max_step: number | null }>`SELECT MAX(step) AS max_step FROM _feature_migrations WHERE feature_id = ${namespace}`.execute(db);
  const done = Number(row.rows[0]?.max_step ?? 0);
  if (done > steps.length) {
    throw new Error(`Database namespace "${namespace}" is at step ${done}, newer than supported step ${steps.length}.`);
  }

  for (let i = done; i < steps.length; i++) {
    const stepNumber = i + 1;
    const ddl = stepSql(steps[i], meta.dialect);
    await db.transaction().execute(async (tx) => {
      await meta.execRaw(ddl);
      await sql`INSERT INTO _feature_migrations (feature_id, step, applied_at) VALUES (${namespace}, ${stepNumber}, ${Date.now()})`.execute(tx);
    });
  }
}

/** Opens the app's SQLite database (fresh-install schema, WAL mode, foreign keys on) via Kysely. */
export async function openAppDatabase(path: string): Promise<AppDb> {
  mkdirSync(dirname(path), { recursive: true });
  const raw = new DatabaseSync(path);
  execRawSqlite(raw, 'PRAGMA journal_mode = WAL');
  execRawSqlite(raw, 'PRAGMA foreign_keys = OFF');
  const db = new Kysely<AppDatabase>({ dialect: new NodeSqliteDialect(raw) });
  registerDialectMeta(db as unknown as Kysely<unknown>, 'sqlite', async (rawSql) => execRawSqlite(raw, rawSql));
  await runKyselyMigrations(db as unknown as Kysely<unknown>, buildCoreMigrations('sqlite'));
  execRawSqlite(raw, 'PRAGMA foreign_keys = ON');

  return db;
}

/** Opens an isolated in-memory SQLite database with the full core schema applied (for tests & ephemeral runs). */
export async function openMemoryDatabase(): Promise<AppDb> {
  const raw = new DatabaseSync(':memory:');
  const db = new Kysely<AppDatabase>({ dialect: new NodeSqliteDialect(raw) });
  registerDialectMeta(db as unknown as Kysely<unknown>, 'sqlite', async (rawSql) => execRawSqlite(raw, rawSql));
  await runKyselyMigrations(db as unknown as Kysely<unknown>, buildCoreMigrations('sqlite'));
  execRawSqlite(raw, 'PRAGMA foreign_keys = ON');

  return db;
}

/** Wraps an existing `DatabaseSync` handle in a Kysely `AppDb` without opening a second connection (used during incremental store migration). */
export function wrapSqliteDatabase(raw: DatabaseSync): AppDb {
  const db = new Kysely<AppDatabase>({ dialect: new NodeSqliteDialect(raw) });
  registerDialectMeta(db as unknown as Kysely<unknown>, 'sqlite', async (rawSql) => execRawSqlite(raw, rawSql));

  return db;
}

/** Wraps a feature's `DatabaseSync` handle in a typed Kysely instance during incremental migration. */
export function createFeatureKysely<Schema>(raw: DatabaseSync): Kysely<Schema> {
  const db = new Kysely<Schema>({ dialect: new NodeSqliteDialect(raw) });
  registerDialectMeta(db as unknown as Kysely<unknown>, 'sqlite', async (rawSql) => execRawSqlite(raw, rawSql));

  return db;
}

/** Runs a feature's migrations inside the shared app database under its own namespace, returning a typed Kysely handle. */
export async function openFeatureDb<Schema>(appDb: AppDb, namespace: string, steps: readonly MigrationStep[]): Promise<Kysely<Schema>> {
  await runMigrations(appDb as unknown as Kysely<unknown>, steps, `contrib:${namespace}`);

  return appDb as unknown as Kysely<Schema>;
}
