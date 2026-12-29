import { CompiledQuery, Kysely, PostgresDialect, sql } from 'kysely';
import type { Pool, PoolClient } from 'pg';
import { createFeatureDb, type LibraryBackend, type RdbmsProvider } from '../../../contracts/rdbms';
import type { NamedMigrations } from '../../../contracts/migration';
import { runNamedMigrations } from '../../../migrator';
import { runUnscoped, scopeSettings } from '../../../../ownership';
import { joiningDialect, runJoined, type SessionScope } from '../../../transactions';
import { postgresCompiler, postgresPrimitives } from './capabilities';
import { PostgresNotifications } from './notifications';
import { enforcePostgresRowSecurity } from './row-security';

function featureSchemaName(featureId: string): string {
  if (!/^[a-z][a-z0-9-]*$/.test(featureId)) {
    throw new Error('Invalid feature ID');
  }

  return `contrib_${featureId.replaceAll('-', '_')}`;
}

/** What the database's row security goes by: who is asking where the query was made. */
function readScope(isLocal: boolean): SessionScope {
  const { ownerId, isUnscoped } = scopeSettings();
  const unscoped = isUnscoped ? 'on' : 'off';

  return {
    key: JSON.stringify([ownerId, unscoped]),
    statement: CompiledQuery.raw(`SELECT set_config($1, $2, ${isLocal}), set_config($3, $4, ${isLocal})`, ['app.owner_id', ownerId, 'app.unscoped', unscoped])
  };
}

/**
 * Tells each connection who is asking as it leaves the pool, so the database's row security can narrow its queries to that user.
 * The scope is read where the query was made, which is why this works for transactions too: they take one connection and keep it.
 */
function withRequestScope(pool: Pool): Pool {
  const connect = pool.connect.bind(pool) as () => Promise<PoolClient>;
  pool.connect = (async () => {
    const client = await connect();
    const { statement } = readScope(false);
    try {
      await client.query(statement.sql, [...statement.parameters]);
    } catch (error) {
      client.release(error as Error);
      throw error;
    }

    return client;
  }) as Pool['connect'];

  return pool;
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
    // Every dialect of this database joins the others' transactions, the features' among them, which only look in another schema.
    const key = {};
    const makeDialect = (schema?: string) => joiningDialect(makeOwnDialect(schema), { key, schema: schema ?? null, readScope: () => readScope(true) });
    /** A dialect whose connections are never anyone else's. */
    const makeOwnDialect = (schema?: string) =>
      new PostgresDialect({
        pool: async () =>
          withRequestScope(
            new Pool({
              connectionString: url,
              ...(schema ? { options: `-c search_path=${schema}` } : {}),
              types: {
                getTypeParser: (oid, format) => (oid === types.builtins.INT8 && format !== 'binary' ? Number : types.getTypeParser(oid, format))
              }
            })
          )
      });

    return {
      dialect: makeDialect(),
      runJoined: (db, work) => runJoined(db, key, work),
      notifications: new PostgresNotifications(url, () => makeOwnDialect()),
      primitives: postgresPrimitives,
      compiler: postgresCompiler,
      enforceRowSecurity: enforcePostgresRowSecurity,
      estimateDatabaseBytes: async () => {
        const db = new Kysely<unknown>({ dialect: makeDialect() });
        try {
          // The size of the whole database, which is no user's.
          const result = await runUnscoped(() => sql<{ size: number | string }>`SELECT pg_database_size(current_database()) AS size`.execute(db));

          return Number(result.rows[0]?.size ?? 0);
        } finally {
          await db.destroy();
        }
      },
      async openFeature<Schema>(featureId: string, migrations: NamedMigrations) {
        const schemaName = featureSchemaName(featureId);
        const admin = new Kysely<unknown>({ dialect: makeDialect() });
        try {
          // A feature's schema is made for everyone, by no user.
          await runUnscoped(() => admin.schema.createSchema(schemaName).ifNotExists().execute());
        } finally {
          await admin.destroy();
        }

        const db = new Kysely<Schema>({ dialect: makeDialect(schemaName) });
        try {
          // Migrations set up every user's tables, so they run with no owner filter.
          await runUnscoped(() => runNamedMigrations(db as unknown as Kysely<unknown>, migrations, postgresCompiler, { migrationTableSchema: schemaName }));

          return createFeatureDb(db, (rules) => enforcePostgresRowSecurity(db as unknown as Kysely<unknown>, rules));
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
