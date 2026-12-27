import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DOMAIN_MIGRATIONS, openAppDatabase } from '@mempengy/core/domains';
import { ThreadStore } from '@mempengy/core/db';
import { StorageRegistry, storageRegistry, type BlobProvider, type BlobStore, type RdbmsProvider } from '@mempengy/core/storage';
import { migrations as computerMigrations } from '@mempengy/features/computer/server/migrations';
import { migrations as workerMigrations } from '@mempengy/features/worker/server/migrations';
import { migrations as codeReviewMigrations } from '@mempengy/features/code-review/server/migrations';
import { migrations as huddleMigrations } from '@mempengy/features/huddle/server/migrations';
import { migrations as visualsMigrations } from '@mempengy/features/visuals/server/migrations';

describe('Pluggable storage registry & domain-owned migrations', () => {
  it('opens an in-memory database, runs per-domain migrations, and queries with defaults', async () => {
    const backend = await storageRegistry.openDatabase('sqlite::memory:');
    const db = await openAppDatabase(backend);
    try {
      const tables = (await db.introspection.getTables({ withInternalKyselyTables: true })).map((table) => table.name);
      for (const domain of DOMAIN_MIGRATIONS) {
        assert.ok(tables.includes(`migrations_${domain.id}`), `missing migrations_${domain.id}`);
      }

      await db.insertInto('workspaces').values({ id: 'ws-1', name: 'Personal', created_at: 100 }).execute();
      await db.insertInto('projects').values({ id: 'proj-1', workspace_id: 'ws-1', name: 'Q4 Brief', created_at: 101 }).execute();

      const row = await db.selectFrom('projects').selectAll().where('id', '=', 'proj-1').executeTakeFirst();
      assert.ok(row);
      assert.equal(row.owner_id, 'local');
      assert.equal(row.name, 'Q4 Brief');
      assert.equal(row.mode, 'work');
    } finally {
      await db.destroy();
    }
  });

  it('persists to disk with WAL mode and survives reopen with FTS intact', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-db-'));
    const file = join(dir, 'app.sqlite');
    try {
      const db1 = await openAppDatabase(await storageRegistry.openDatabase(`sqlite:${file}`));
      const thread = await new ThreadStore(db1).create(null, 'm', { title: 'Migration history' });
      await db1.destroy();

      const db2 = await openAppDatabase(await storageRegistry.openDatabase(`sqlite:${file}`));
      const hits = await new ThreadStore(db2).searchTitles('mig hist', 'work');
      assert.deepEqual(
        hits.map((hit) => hit.id),
        [thread.id]
      );
      await db2.destroy();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs all contrib feature migrations cleanly via openFeature', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-features-'));
    try {
      const backend = await storageRegistry.openDatabase(`sqlite:${join(dir, 'app.db')}`, { featureDir: join(dir, 'features') });
      const db = await openAppDatabase(backend);
      try {
        for (const [id, migrations, expectedTable] of [
          ['computer', computerMigrations, 'chat_access'],
          ['worker', workerMigrations, 'workers'],
          ['code-review', codeReviewMigrations, 'review_sessions'],
          ['huddle', huddleMigrations, 'huddles'],
          ['visuals', visualsMigrations, 'visuals_shown']
        ] as const) {
          const featureDb = await backend.openFeature(id, migrations);
          try {
            const tables = (await featureDb.kysely.introspection.getTables()).map((table) => table.name);
            assert.ok(tables.includes(expectedTable), `${id} missing ${expectedTable}`);
          } finally {
            await featureDb.close();
          }
        }
      } finally {
        await db.destroy();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('scopes local and memory blob stores by namespace without collisions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-blobs-'));
    try {
      for (const url of ['memory:', `file:${dir}`]) {
        const root = await storageRegistry.openBlobStore(url);
        const artifacts = root.scope('blobs');
        const attachments = root.scope('attachments');
        const key = await artifacts.put(new TextEncoder().encode('hello'), { ownerId: 'local', contentType: 'text/plain', filename: 'a.txt' });
        assert.equal(new TextDecoder().decode((await artifacts.get(key))!), 'hello');
        assert.equal(await attachments.get(key), null);
        assert.ok((await artifacts.size()) >= 5);
        assert.equal(await attachments.size(), 0);
        await artifacts.clear();
        assert.equal(await artifacts.get(key), null);
        assert.equal(await artifacts.size(), 0);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('allows onboarding custom RDBMS and Blob providers via StorageRegistry without modifying core', async () => {
    let rdbmsCalledWith = '';
    let blobCalledWith = '';
    const mockRdbms: RdbmsProvider = {
      id: 'mock-sql',
      schemes: ['mocksql:'],
      async open(url) {
        rdbmsCalledWith = url;

        return storageRegistry.openDatabase('sqlite::memory:');
      }
    };
    const mockBlob: BlobProvider = {
      id: 'mock-s3',
      schemes: ['s3:'],
      async open(url): Promise<BlobStore> {
        blobCalledWith = url;

        return storageRegistry.openBlobStore('memory:');
      }
    };

    const customRegistry = new StorageRegistry({ rdbmsProviders: [mockRdbms], blobProviders: [mockBlob] });
    const backend = await customRegistry.openDatabase('mocksql://test/db');
    const blobs = await customRegistry.openBlobStore('s3://my-bucket/prefix');
    assert.equal(rdbmsCalledWith, 'mocksql://test/db');
    assert.equal(blobCalledWith, 's3://my-bucket/prefix');
    const key = await blobs.scope('test').put(new Uint8Array([1, 2, 3]), { ownerId: 'u', contentType: 'application/octet-stream' });
    assert.deepEqual(await blobs.scope('test').get(key), new Uint8Array([1, 2, 3]));
    assert.equal(await blobs.size(), 3);
    await customRegistry.clearBlobStore('s3://my-bucket/prefix');
    const db = await openAppDatabase(backend);
    await db.destroy();
  });

  it('clears a file-backed SQLite database via storageRegistry.clearDatabase', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-clear-db-'));
    const file = join(dir, 'app.db');
    try {
      const db = await openAppDatabase(await storageRegistry.openDatabase(`sqlite:${file}`));
      await db.insertInto('workspaces').values({ id: 'ws-clear', name: 'To clear', created_at: 1 }).execute();
      await db.destroy();

      await storageRegistry.clearDatabase(`sqlite:${file}`);
      const reopened = await openAppDatabase(await storageRegistry.openDatabase(`sqlite:${file}`));
      const rows = await reopened.selectFrom('workspaces').selectAll().execute();
      assert.deepEqual(rows, []);
      await reopened.destroy();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
