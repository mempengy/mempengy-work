import type { Kysely } from 'kysely';
import { OwnerScopePlugin, runUnscoped, type OwnershipMap } from '../ownership';
import { createFeatureDb, type FeatureDb, type FeatureMigrations, type OpenFeatureDatabase } from './feature-database';
import type { MigrationBuilder } from '../storage/contracts/migration';

const OWNER_COLUMN = 'owner_id';

/**
 * The tables a feature's migrations leave behind, and which of them are shared. Each migration is run against a builder that only
 * takes note, so this works whether or not the migrations were applied before, and no feature has to list its tables twice.
 */
export async function declaredTables(migrations: FeatureMigrations): Promise<{ owned: string[]; shared: string[] }> {
  const tables = new Map<string, boolean>();
  const builder: MigrationBuilder = {
    createTable: async (name, definition) => void tables.set(name, definition.shared === true),
    dropTable: async (name) => void tables.delete(name),
    addColumn: async () => undefined,
    dropColumn: async () => undefined,
    createIndex: async () => undefined,
    dropIndex: async () => undefined,
    createFullTextIndex: async () => undefined,
    dropFullTextIndex: async () => undefined
  };
  for (const name of Object.keys(migrations).sort()) {
    await migrations[name].up(builder);
  }

  const entries = [...tables];

  return { owned: entries.filter(([, isShared]) => !isShared).map(([name]) => name), shared: entries.filter(([, isShared]) => isShared).map(([name]) => name) };
}

/**
 * Gives every table that does not have one an `owner_id` column, set to `local` on the rows that are already there. This is how a
 * feature's tables become one user's each, with no line in the feature: an existing install, and a table made by a later migration,
 * are brought along by the same step, and running it again changes nothing.
 */
async function addOwnerColumns(kysely: Kysely<unknown>, tables: readonly string[]): Promise<void> {
  const tablesNow = await kysely.introspection.getTables();
  const existing = new Map(tablesNow.map((table) => [table.name, table.columns.map((column) => column.name)]));
  for (const table of tables) {
    const columns = existing.get(table);
    if (!columns) {
      continue;
    }

    if (!columns.includes(OWNER_COLUMN)) {
      await kysely.schema
        .alterTable(table)
        .addColumn(OWNER_COLUMN, 'varchar(191)', (column) => column.notNull().defaultTo('local'))
        .execute();
    }

    await kysely.schema.createIndex(`${table}_owner`).ifNotExists().on(table).column(OWNER_COLUMN).execute();
  }
}

export interface OwnedDatabase<Schema> {
  /** The connection with no owner rule of its own: every use of it has to add one. */
  database: FeatureDb<Schema>;
  map: OwnershipMap;
}

/** Opens a feature's database, migrates it and makes each of its tables carry `owner_id`, except those the feature declares `shared`. */
export async function prepareOwnedDatabase<Schema>(open: OpenFeatureDatabase, id: string, migrations: FeatureMigrations): Promise<OwnedDatabase<Schema>> {
  const database = await open<Schema>(id, migrations);
  try {
    const { owned } = await declaredTables(migrations);
    await addOwnerColumns(database.kysely as Kysely<unknown>, owned);
    const map: OwnershipMap = Object.fromEntries(owned.map((table) => [table, { kind: 'owner', column: OWNER_COLUMN } as const]));

    // The feature's own schema gets the same rule inside the database, behind the query rule.
    await runUnscoped(async () => database.enforceRowSecurity?.(map));

    return { database, map };
  } catch (error) {
    await database.close();
    throw error;
  }
}

/**
 * Opens a feature's database so that it belongs to whoever is asking: every query is narrowed to the current user, as the app's own
 * database is (see `OwnerScopePlugin`). The host uses a view bound to one owner instead (see `feature-databases.ts`).
 */
export async function openOwnedFeatureDatabase<Schema>(open: OpenFeatureDatabase, id: string, migrations: FeatureMigrations): Promise<FeatureDb<Schema>> {
  const { database, map } = await prepareOwnedDatabase<Schema>(open, id, migrations);

  return createFeatureDb(database.kysely.withPlugin(new OwnerScopePlugin(map)));
}
