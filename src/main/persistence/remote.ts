import { Kysely, PostgresDialect, sql, type Dialect } from 'kysely';
import { Pool, types, type PoolConfig } from 'pg';
import { createPool, type PoolOptions } from 'mysql2';
import { createFeatureDb, type FeatureMigrations } from '../contrib-host/feature-database';
import type { LibraryBackend } from '../boot/library';
import type { SqlDialect } from './database';
import { runKyselyMigrations, type MigrationMap } from './migrator';
import { AppMysqlDialect, mysqlSchema } from './mysql-dialect';
import { postgresSchema } from './postgres-dialect';
import { mysqlQueries, postgresQueries } from './remote-queries';

async function openFeature<Schema>(dialect: Dialect, schema: SqlDialect, modules: FeatureMigrations, migrationTableSchema?: string) {
  const db = new Kysely<Schema>({ dialect });
  const migrations: MigrationMap = {};
  for (const [index, module] of modules.entries()) {
    const name = String(index + 1).padStart(6, '0');
    migrations[name] = {
      up:
        typeof module === 'string'
          ? async (tx) => {
              await sql.raw(module).execute(tx);
            }
          : module.up(schema)
    };
  }

  try {
    await runKyselyMigrations(db as unknown as Kysely<unknown>, migrations, { migrationTableSchema });

    return createFeatureDb(db);
  } catch (error) {
    await db.destroy();
    throw error;
  }
}

function featureName(id: string) {
  if (!/^[a-z][a-z0-9-]*$/.test(id)) {
    throw new Error('Invalid feature ID');
  }

  return `contrib_${id.replaceAll('-', '_')}`;
}

export function createPostgresBackend(config: PoolConfig): LibraryBackend {
  const makeDialect = (schema?: string) =>
    new PostgresDialect({
      pool: async () =>
        new Pool({
          ...config,
          ...(schema && { options: `-c search_path=${schema}` }),
          types: {
            getTypeParser: (oid, format) => (oid === types.builtins.INT8 && format !== 'binary' ? Number : types.getTypeParser(oid, format))
          }
        })
    });

  return {
    dialect: makeDialect(),
    queries: postgresQueries,
    schema: postgresSchema,
    async openFeature(id, modules) {
      const name = featureName(id);
      const admin = new Kysely<unknown>({ dialect: makeDialect() });
      try {
        await admin.schema.createSchema(name).ifNotExists().execute();
      } finally {
        await admin.destroy();
      }

      return openFeature(makeDialect(name), postgresSchema, modules, name);
    }
  };
}

export function createMysqlBackend(config: PoolOptions): LibraryBackend {
  const database = config.database ?? (config.uri ? decodeURIComponent(new URL(config.uri).pathname.slice(1)) : undefined);
  if (!database) {
    throw new Error('A MySQL database name is required.');
  }

  const makeDialect = (database: string) =>
    new AppMysqlDialect({
      pool: async () => createPool({ ...config, database, flags: ['-FOUND_ROWS'], charset: 'utf8mb4' })
    });

  return {
    dialect: makeDialect(database),
    queries: mysqlQueries,
    schema: mysqlSchema,
    async openFeature(id, modules) {
      const name = `${database}_${featureName(id)}`;
      const admin = new Kysely<unknown>({ dialect: makeDialect(database) });
      try {
        await sql`CREATE DATABASE IF NOT EXISTS ${sql.id(name)} CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`.execute(admin);
      } finally {
        await admin.destroy();
      }

      return openFeature(makeDialect(name), mysqlSchema, modules);
    }
  };
}

/** The server selects the database explicitly. An omitted URL uses the local backend. */
export function backendFromUrl(url?: string): LibraryBackend | undefined {
  if (!url) {
    return undefined;
  }
  const { protocol, pathname } = new URL(url);
  if (!pathname || pathname === '/') {
    throw new Error('The database URL must include a database name.');
  }

  if (protocol === 'postgres:' || protocol === 'postgresql:') {
    return createPostgresBackend({ connectionString: url });
  }

  if (protocol === 'mysql:') {
    return createMysqlBackend({ uri: url });
  }

  throw new Error('Unsupported database URL protocol.');
}
