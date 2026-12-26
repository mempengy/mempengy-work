import { Kysely, sql, type ColumnDefinitionBuilder, type CreateTableBuilder, type Dialect } from 'kysely';
import type { AppDatabase } from './schema';
import type { DatabaseQueries } from './queries';
import { buildMigrations as buildCoreMigrations } from './migrations';
import { runKyselyMigrations } from './migrator';

export type AppDb = Kysely<AppDatabase> & { readonly queries: DatabaseQueries };
type DataTypeExpression = Parameters<CreateTableBuilder<string>['addColumn']>[1];

/** Schema capabilities supplied by the selected driver, including its own search DDL. */
export interface SqlDialect {
  autoId: { type: DataTypeExpression; build: (column: ColumnDefinitionBuilder) => ColumnDefinitionBuilder };
  binary: DataTypeExpression;
  searchIndexes: readonly string[];
}

export interface DatabaseBackend {
  dialect: Dialect;
  queries: DatabaseQueries;
  schema: SqlDialect;
  estimateDatabaseBytes?: () => number;
  afterMigrations?: () => void | Promise<void>;
}

export type MigrationStep = string | ((tx: Kysely<unknown>) => Promise<void>);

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

/**
 * Applies ordered migration steps once per namespace using `_feature_migrations`.
 * Refuses databases ahead of `steps.length` so newer schemas are never misread by older builds.
 */
export async function runMigrations(db: Kysely<unknown>, steps: readonly MigrationStep[], namespace: string): Promise<void> {
  await ensureMigrationsTable(db);

  const row = await sql<{ max_step: number | null }>`SELECT MAX(step) AS max_step FROM _feature_migrations WHERE feature_id = ${namespace}`.execute(db);
  const done = Number(row.rows[0]?.max_step ?? 0);
  if (done > steps.length) {
    throw new Error(`Database namespace "${namespace}" is at step ${done}, newer than supported step ${steps.length}.`);
  }

  for (let i = done; i < steps.length; i++) {
    const stepNumber = i + 1;
    const step = steps[i];
    await db.transaction().execute(async (tx) => {
      if (typeof step === 'string') {
        await sql.raw(step).execute(tx);
      } else {
        await step(tx);
      }

      await sql`INSERT INTO _feature_migrations (feature_id, step, applied_at) VALUES (${namespace}, ${stepNumber}, ${Date.now()})`.execute(tx);
    });
  }
}

export async function openAppDatabase(backend: DatabaseBackend): Promise<AppDb> {
  const db = Object.assign(new Kysely<AppDatabase>({ dialect: backend.dialect }), { queries: backend.queries });
  try {
    await runKyselyMigrations(db as unknown as Kysely<unknown>, buildCoreMigrations(backend.schema));
    await backend.afterMigrations?.();

    return db;
  } catch (error) {
    await db.destroy();
    throw error;
  }
}

/** Runs a feature's migrations inside the shared app database under its own namespace, returning a typed Kysely handle. */
export async function openFeatureDb<Schema>(appDb: AppDb, namespace: string, steps: readonly MigrationStep[]): Promise<Kysely<Schema>> {
  await runMigrations(appDb as unknown as Kysely<unknown>, steps, `contrib:${namespace}`);

  return appDb as unknown as Kysely<Schema>;
}
