import type { Compilable, Kysely, Transaction } from 'kysely';
import type { MigrationModule } from '../persistence';

/** Ordered migrations. Existing features may still supply a portable SQL statement per step. */
export type FeatureMigrations = readonly (MigrationModule | string)[];

export type OpenFeatureDatabase = <Schema>(featureId: string, migrations: FeatureMigrations) => Promise<FeatureDb<Schema>>;

/** The host owns the connection and isolates each feature's tables. */
export interface FeatureDb<Schema = unknown> {
  readonly kysely: Kysely<Schema>;
  all<Row>(query: Compilable<Row>): Promise<Row[]>;
  first<Row>(query: Compilable<Row>): Promise<Row | undefined>;
  run(query: Compilable<unknown>): Promise<{ changes: number; insertId: number }>;
  transaction<T>(work: (tx: Transaction<Schema>) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function createFeatureDb<Schema>(kysely: Kysely<Schema>): FeatureDb<Schema> {
  return {
    kysely,
    all: async (query) => (await kysely.executeQuery(query)).rows,
    first: async (query) => (await kysely.executeQuery(query)).rows[0],
    run: async (query) => {
      const result = await kysely.executeQuery(query);
      return { changes: Number(result.numAffectedRows ?? 0), insertId: Number(result.insertId ?? 0) };
    },
    transaction: (work) => kysely.transaction().execute(work),
    close: () => kysely.destroy()
  };
}
