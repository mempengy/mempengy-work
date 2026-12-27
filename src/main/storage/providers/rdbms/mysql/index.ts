import { Kysely, sql } from 'kysely';
import { createFeatureDb, type LibraryBackend, type RdbmsProvider } from '../../../contracts/rdbms';
import type { NamedMigrations } from '../../../contracts/migration';
import { runNamedMigrations } from '../../../migrator';
import { mysqlCompiler, mysqlPrimitives } from './capabilities';
import { AppMysqlDialect } from './dialect';

function featureDatabaseName(baseDatabase: string, featureId: string): string {
  if (!/^[a-z][a-z0-9-]*$/.test(featureId)) {
    throw new Error('Invalid feature ID');
  }

  return `${baseDatabase}_contrib_${featureId.replaceAll('-', '_')}`;
}

export class MysqlProvider implements RdbmsProvider {
  readonly id = 'mysql';
  readonly schemes = ['mysql:'] as const;

  async open(url: string): Promise<LibraryBackend> {
    const parsed = new URL(url);
    const database = parsed.pathname ? decodeURIComponent(parsed.pathname.slice(1)) : '';
    if (!database) {
      throw new Error('A MySQL database name is required.');
    }

    const { createPool } = await import('mysql2');
    const makeDialect = (targetDatabase: string) =>
      new AppMysqlDialect({
        pool: async () => createPool({ uri: url, database: targetDatabase, flags: ['-FOUND_ROWS'], charset: 'utf8mb4' })
      });

    return {
      dialect: makeDialect(database),
      primitives: mysqlPrimitives,
      compiler: mysqlCompiler,
      estimateDatabaseBytes: async () => {
        const db = new Kysely<unknown>({ dialect: makeDialect(database) });
        try {
          const result = await sql<{ size: number | string | null }>`
            SELECT COALESCE(SUM(data_length + index_length), 0) AS size
            FROM information_schema.tables
            WHERE table_schema = ${database} OR table_schema LIKE ${`${database}_contrib_%`}`.execute(db);

          return Number(result.rows[0]?.size ?? 0);
        } finally {
          await db.destroy();
        }
      },
      async openFeature<Schema>(featureId: string, migrations: NamedMigrations) {
        const name = featureDatabaseName(database, featureId);
        const admin = new Kysely<unknown>({ dialect: makeDialect(database) });
        try {
          await sql`CREATE DATABASE IF NOT EXISTS ${sql.id(name)} CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`.execute(admin);
        } finally {
          await admin.destroy();
        }

        const db = new Kysely<Schema>({ dialect: makeDialect(name) });
        try {
          await runNamedMigrations(db as unknown as Kysely<unknown>, migrations, mysqlCompiler);

          return createFeatureDb(db);
        } catch (error) {
          await db.destroy();
          throw error;
        }
      }
    };
  }

  async clear(url: string): Promise<void> {
    const parsed = new URL(url);
    const database = parsed.pathname ? decodeURIComponent(parsed.pathname.slice(1)) : '';
    if (!database) {
      throw new Error('A MySQL database name is required.');
    }

    const { createPool } = await import('mysql2');
    const admin = new Kysely<unknown>({
      dialect: new AppMysqlDialect({ pool: async () => createPool({ uri: url, database, flags: ['-FOUND_ROWS'], charset: 'utf8mb4' }) })
    });
    try {
      const featureDbs = await sql<{ schema_name: string }>`
        SELECT schema_name FROM information_schema.schemata
        WHERE schema_name LIKE ${`${database}_contrib_%`}`.execute(admin);
      for (const row of featureDbs.rows) {
        await sql`DROP DATABASE IF EXISTS ${sql.id(row.schema_name)}`.execute(admin);
      }

      await sql`SET FOREIGN_KEY_CHECKS = 0`.execute(admin);
      const tables = await sql<{ table_name: string }>`
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = ${database}`.execute(admin);
      for (const row of tables.rows) {
        await sql`DROP TABLE IF EXISTS ${sql.id(row.table_name)}`.execute(admin);
      }

      await sql`SET FOREIGN_KEY_CHECKS = 1`.execute(admin);
    } finally {
      await admin.destroy();
    }
  }
}
