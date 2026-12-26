import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import { computerMigrations } from '../../contrib/computer/server/database-steps';
import { workerMigrations } from '../../contrib/worker/server/steps';
import { migrations as codeReviewMigrations } from '../../contrib/code-review/server/migrations';
import { buildHuddleMigrations } from '../../contrib/huddle/server/steps';
import {
  buildCoreMigrations,
  LocalBlobStore,
  openAppDatabase,
  openFeatureDb,
  openMemoryDatabase,
  runKyselyMigrations,
  runMigrations,
  wrapSqliteDatabase,
  type MigrationStep
} from '../../src/main/persistence';

describe('Kysely NodeSqliteDialect & migrations', () => {
  it('opens an in-memory database, inserts and queries with owner_id default', async () => {
    const db = await openMemoryDatabase();
    try {
      await db.insertInto('workspaces').values({ id: 'ws-1', name: 'Personal', created_at: 100 }).execute();
      await db
        .insertInto('projects')
        .values({ id: 'proj-1', workspace_id: 'ws-1', name: 'Q4 Brief', created_at: 101 })
        .execute();

      const row = await db.selectFrom('projects').selectAll().where('id', '=', 'proj-1').executeTakeFirst();
      assert.ok(row);
      assert.equal(row.owner_id, 'local');
      assert.equal(row.name, 'Q4 Brief');
      assert.equal(row.mode, 'work');
    } finally {
      await db.destroy();
    }
  });

  it('persists to disk with WAL mode and survives reopen', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-db-'));
    const file = join(dir, 'app.sqlite');
    try {
      const db1 = await openAppDatabase(file);
      await db1.insertInto('workspaces').values({ id: 'ws-disk', name: 'Disk WS', created_at: 1 }).execute();
      await db1.destroy();

      const db2 = await openAppDatabase(file);
      const found = await db2.selectFrom('workspaces').select(['id', 'name', 'owner_id']).where('id', '=', 'ws-disk').executeTakeFirst();
      assert.deepEqual(found, { id: 'ws-disk', name: 'Disk WS', owner_id: 'local' });
      await db2.destroy();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rolls back failed transactions cleanly', async () => {
    const db = await openMemoryDatabase();
    try {
      await assert.rejects(
        db.transaction().execute(async (tx) => {
          await tx.insertInto('workspaces').values({ id: 'ws-rollback', name: 'Temp', created_at: 1 }).execute();
          throw new Error('boom');
        }),
        /boom/
      );

      const row = await db.selectFrom('workspaces').select('id').where('id', '=', 'ws-rollback').executeTakeFirst();
      assert.equal(row, undefined);
    } finally {
      await db.destroy();
    }
  });

  it('serializes concurrent transactions on the single SQLite connection', async () => {
    const db = await openMemoryDatabase();
    try {
      await Promise.all(
        [1, 2, 3, 4, 5].map((n) =>
          db.transaction().execute(async (tx) => {
            await new Promise((resolve) => setTimeout(resolve, 10 - n));
            await tx.insertInto('workspaces').values({ id: `ws-${n}`, name: `WS ${n}`, created_at: n }).execute();
          })
        )
      );

      const rows = await db.selectFrom('workspaces').select('id').execute();
      assert.equal(rows.length, 5);
    } finally {
      await db.destroy();
    }
  });

  it('supports feature-namespaced migrations and refuses future steps', async () => {
    interface DemoDb {
      contrib_demo_items: { id: string; label: string };
    }
    const steps: MigrationStep[] = [
      `CREATE TABLE contrib_demo_items (id TEXT PRIMARY KEY, label TEXT NOT NULL)`,
      `CREATE INDEX contrib_demo_items_label ON contrib_demo_items (label)`
    ];
    const db = await openMemoryDatabase();
    try {
      const demo = await openFeatureDb<DemoDb>(db, 'demo', steps);
      await demo.insertInto('contrib_demo_items').values({ id: '1', label: 'hello' }).execute();
      // Re-running is idempotent.
      await openFeatureDb<DemoDb>(db, 'demo', steps);
      const found = await demo.selectFrom('contrib_demo_items').selectAll().where('id', '=', '1').executeTakeFirst();
      assert.deepEqual(found, { id: '1', label: 'hello' });

      // Older build with fewer steps must refuse to open.
      await assert.rejects(runMigrations(db as never, steps.slice(0, 1), 'contrib:demo'), /newer than supported step 1/);
    } finally {
      await db.destroy();
    }
  });
});

describe('LocalBlobStore', () => {
  it('stores, reads, inspects metadata, deletes, and rejects invalid keys', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-blobs-'));
    try {
      const store = new LocalBlobStore(dir);
      const bytes = new Uint8Array([1, 2, 3, 4, 5]);
      const key = await store.put(bytes, { ownerId: 'local', contentType: 'application/octet-stream', filename: 'deck.pptx' });
      assert.match(key, /^[0-9a-f-]{36}$/);

      const read = await store.get(key);
      assert.deepEqual(read, bytes);

      const meta = await store.meta(key);
      assert.equal(meta?.ownerId, 'local');
      assert.equal(meta?.filename, 'deck.pptx');
      assert.equal(meta?.size, 5);

      await store.delete(key);
      assert.equal(await store.get(key), null);
      assert.equal(await store.meta(key), null);

      // Path traversal keys are safely rejected.
      assert.equal(await store.get('../secret'), null);
      await store.delete('../../etc/passwd');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Kysely Migrator & portable db.schema', () => {
  it('runs all 4 contrib migration maps via Kysely Migrator on SQLite (idempotently)', async () => {
    const sets = [
      ['computer', computerMigrations],
      ['worker', workerMigrations],
      ['code_review', codeReviewMigrations],
      ['huddle', buildHuddleMigrations('sqlite')]
    ] as const;

    for (const [name, migrations] of sets) {
      const db = wrapSqliteDatabase(new DatabaseSync(':memory:'));
      try {
        await runKyselyMigrations(db as unknown as Kysely<unknown>, migrations, { migrationTableName: `kysely_migrations_${name}` });
        // Second run is a clean no-op.
        await runKyselyMigrations(db as unknown as Kysely<unknown>, migrations, { migrationTableName: `kysely_migrations_${name}` });
      } finally {
        await db.destroy();
      }
    }
  });

  it('compiles core and all 4 contrib db.schema migrations for PostgreSQL with zero AUTOINCREMENT and proper types', async () => {
    const compiledSql: string[] = [];
    const pgDb = new Kysely<unknown>({
      dialect: {
        createAdapter: () => new PostgresAdapter(),
        createDriver: () => {
          const base = new DummyDriver();

          return {
            init: () => base.init(),
            beginTransaction: () => base.beginTransaction(),
            commitTransaction: () => base.commitTransaction(),
            rollbackTransaction: () => base.rollbackTransaction(),
            releaseConnection: () => base.releaseConnection(),
            destroy: () => base.destroy(),
            async acquireConnection() {
              const conn = await base.acquireConnection();
              const origExec = conn.executeQuery.bind(conn);

              return {
                ...conn,
                async executeQuery(query) {
                  compiledSql.push(query.sql);

                  return origExec(query);
                }
              };
            }
          };
        },
        createIntrospector: (db) => new PostgresIntrospector(db),
        createQueryCompiler: () => new PostgresQueryCompiler()
      }
    });

    try {
      const all = [buildCoreMigrations('postgres'), computerMigrations, workerMigrations, codeReviewMigrations, buildHuddleMigrations('postgres')];
      for (const migrations of all) {
        for (const migration of Object.values(migrations)) {
          await migration.up(pgDb);
        }
      }
    } finally {
      await pgDb.destroy();
    }

    const joined = compiledSql.join('\n');
    assert.ok(compiledSql.length > 30, 'expected compiled Postgres DDL statements');
    assert.ok(!/\bAUTO_?INCREMENT\b/i.test(joined), 'Postgres SQL must not contain AUTOINCREMENT or auto_increment');
    assert.match(joined, /\bserial primary key\b/i, 'integer autoIncrement PKs must compile to serial primary key');
    assert.match(joined, /\bbigint\b/i, 'timestamps must compile to bigint');
    assert.match(joined, /\bbytea\b/i, 'binary columns must compile to bytea');
    assert.match(joined, /using gin \(to_tsvector/i, 'search indexes must compile to Postgres GIN tsvector');
  });
});
