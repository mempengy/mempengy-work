import { Kysely, PostgresDialect, sql } from 'kysely';
import { createFeatureDb, type LibraryBackend, type RdbmsProvider } from '../../../contracts/rdbms';
import type { NamedMigrations } from '../../../contracts/migration';
import { runNamedMigrations } from '../../../migrator';
import { postgresCompiler, postgresPrimitives } from './capabilities';

function featureSchemaName(featureId: string): string {
  if (!/^[a-z][a-z0-9-]*$/.test(featureId)) {
    throw new Error('Invalid feature ID');
  }

  return `contrib_${featureId.replaceAll('-', '_')}`;
}

export class PostgresProvider implements RdbmsProvider {
  readonly id = 'postgres';
  readonly schemes = ['postgres:', 'postgresql:'] as const;

  async open(url: string): Promise<LibraryBackend> {
    const { pathname } = new URL(url);
    if (!pathname || pathname === '/') {
      throw new Error('The database URL must include a database name.');
    }

    const { Pool, types } = await import('pg');
    const makeDialect = (schema?: string) =>
      new PostgresDialect({
        pool: async () =>
          new Pool({
            connectionString: url,
            ...(schema ? { options: `-c search_path=${schema}` } : {}),
            types: {
              getTypeParser: (oid, format) => (oid === types.builtins.INT8 && format !== 'binary' ? Number : types.getTypeParser(oid, format))
            }
          })
      });

    return {
      dialect: makeDialect(),
      primitives: postgresPrimitives,
      compiler: postgresCompiler,
      estimateDatabaseBytes: async () => {
        const db = new Kysely<unknown>({ dialect: makeDialect() });
        try {
          const result = await sql<{ size: number | string }>`SELECT pg_database_size(current_database()) AS size`.execute(db);

          return Number(result.rows[0]?.size ?? 0);
        } finally {
          await db.destroy();
        }
      },
      async openFeature<Schema>(featureId: string, migrations: NamedMigrations) {
        const schemaName = featureSchemaName(featureId);
        const admin = new Kysely<unknown>({ dialect: makeDialect() });
        try {
          await admin.schema.createSchema(schemaName).ifNotExists().execute();
        } finally {
          await admin.destroy();
        }

        const db = new Kysely<Schema>({ dialect: makeDialect(schemaName) });
        try {
          await runNamedMigrations(db as unknown as Kysely<unknown>, migrations, postgresCompiler, { migrationTableSchema: schemaName });

          return createFeatureDb(db);
        } catch (error) {
          await db.destroy();
          throw error;
        }
      }
    };
  }

  async clear(url: string): Promise<void> {
    const { Pool } = await import('pg');
    const admin = new Kysely<unknown>({ dialect: new PostgresDialect({ pool: async () => new Pool({ connectionString: url }) }) });
    try {
      const schemas = await sql<{ schema_name: string }>`
        SELECT schema_name FROM information_schema.schemata
        WHERE schema_name LIKE 'contrib_%'`.execute(admin);
      for (const row of schemas.rows) {
        await sql`DROP SCHEMA IF EXISTS ${sql.id(row.schema_name)} CASCADE`.execute(admin);
      }

      await sql`DROP SCHEMA IF EXISTS public CASCADE`.execute(admin);
      await sql`CREATE SCHEMA public`.execute(admin);
    } finally {
      await admin.destroy();
    }
  }
}
