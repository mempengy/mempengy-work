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
}
