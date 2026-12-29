import { rawDataHalf } from '../support/raw-data-half';
import type { FeatureDb } from '@mempengy/core/contrib-host/feature-database';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createTestDb, migrateDatabase, openFeatureDatabases, wrapTestDb } from '../support/db-fixture';
import { createFeatureHost, type HostDeps } from '@mempengy/core/contrib-host/host';
import type { MainFeature } from '@mempengy/core/contrib-host/types';
import { col, type NamedMigrations } from '@mempengy/core/storage';
import { exportAll } from '@mempengy/core/transfer/export';
import { applyImport } from '@mempengy/core/transfer/import';

const STEP_1: NamedMigrations = {
  '0001_create_note': {
    async up(migration) {
      await migration.createTable('note', {
        columns: {
          chat: col.string(191, { notNull: true }),
          body: col.text({ notNull: true })
        }
      });
    }
  }
};

const STEPS: NamedMigrations = {
  ...STEP_1,
  '0002_index_note_chat': {
    async up(migration) {
      await migration.createIndex('note', { name: 'note_chat', columns: ['chat'] });
    }
  }
};

const hostDeps = (dir: string): HostDeps => ({
  settingsDir: join(dir, 'settings'),
  dataDir: join(dir, 'data'),
  openDatabase: openFeatureDatabases(join(dir, 'databases')),
  chat: () => undefined,
  resourceIdOf: (id) => id,
  rootOf: () => null,
  spawnIsolated: () => {
    throw new Error('not used');
  },
  astGrep: () => Promise.resolve(null),
  invalidateAgents: () => undefined,
  windowOfSender: () => undefined,
  send: () => 0
});

/** A feature that keeps a note per chat in a database of its own, and moves it with export and import. */
function notesFeature(): MainFeature & { db: () => FeatureDb<{ note: { chat: string; body: string } }> } {
  let db: FeatureDb<{ note: { chat: string; body: string } }> | undefined;

  const kept = rawDataHalf<Notes>(STEPS);

  return {
    manifest: { id: 'notes', tools: {} },
    dataHalf: kept.dataHalf,
    db: () => db!,
    async setup(context) {
      db = await kept.openDatabase(context);

      return {
        onThreadDeleted: async (chatId) => void (await db!.run(db!.kysely.deleteFrom('note').where('chat', '=', chatId))),
        sweepOrphans: async (live) => {
          for (const { chat } of await db!.all(db!.kysely.selectFrom('note').select('chat').distinct())) {
            if (!live.has(chat)) {
              await db!.run(db!.kysely.deleteFrom('note').where('chat', '=', chat));
            }
          }
        },
        exportData: () => db!.all(db!.kysely.selectFrom('note').select(['chat', 'body'])),
        importData: async (exported, importedChatIds) => {
          for (const row of exported as { chat: string; body: string }[]) {
            if (importedChatIds.has(row.chat)) {
              await db!.run(db!.kysely.insertInto('note').values({ chat: row.chat, body: row.body }));
            }
          }
        }
      };
    }
  };
}

type Notes = { note: { chat: string; body: string } };

/** An import into an app with nothing of its own: nothing moves. */
const identityShift = { artifact: (id: number) => id, comment: (id: number) => id, links: (text: string) => text };

const bodiesInFeature = async (db: FeatureDb<Notes>) =>
  (await db.all(db.kysely.selectFrom('note').select(['chat', 'body']).orderBy('chat', 'asc'))).map((row) => `${row.chat}:${row.body}`);

test('a feature database is made once, migrated step by step, and kept between starts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feature-db-'));
  const open = openFeatureDatabases(dir);
  const first = await open<Notes>('x', STEP_1);
  await first.kysely.insertInto('note').values({ chat: 'a', body: 'kept' }).execute();
  await first.close();

  const second = await open<Notes>('x', STEPS);
  assert.deepEqual(await bodiesInFeature(second), ['a:kept']);
  await second.close();
});

test('a step that fails leaves the database where it was', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feature-db-'));
  const open = openFeatureDatabases(dir);
  const failing: NamedMigrations = {
    ...STEP_1,
    '0002_broken': {
      async up() {
        throw new Error('simulated failure');
      }
    }
  };
  await assert.rejects(() => open('broken', failing), /simulated failure/);
  const db = await open<Notes>('broken', STEP_1);
  assert.deepEqual(await bodiesInFeature(db), []);
  await db.close();
});

test('the host gives a feature one database, and removes what a deleted or missing chat left', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feature-db-'));
  const feature = notesFeature();
  const host = await createFeatureHost([feature], hostDeps(dir));
  const db = feature.db();
  await db.run(db.kysely.insertInto('note').values({ chat: 'a', body: 'one' }));
  await db.run(db.kysely.insertInto('note').values({ chat: 'b', body: 'two' }));
  await db.run(db.kysely.insertInto('note').values({ chat: 'c', body: 'three' }));

  await host.threadDeleted('a');
  assert.deepEqual(await bodiesInFeature(db), ['b:two', 'c:three']);
  await host.sweepOrphans(new Set(['b']));
  assert.deepEqual(await bodiesInFeature(db), ['b:two']);
  await host.dispose();
  await assert.rejects(() => db.all(db.kysely.selectFrom('note').select('chat')), 'the database is closed with the app');
});

test('export carries a feature database as JSON, and import brings in only the imported chats', async () => {
  const sourceDir = mkdtempSync(join(tmpdir(), 'feature-src-'));
  const targetDir = mkdtempSync(join(tmpdir(), 'feature-dst-'));
  const sourceFeature = notesFeature();
  const targetFeature = notesFeature();
  const sourceHost = await createFeatureHost([sourceFeature], hostDeps(sourceDir));
  const targetHost = await createFeatureHost([targetFeature], hostDeps(targetDir));

  await sourceFeature.db().run(sourceFeature.db().kysely.insertInto('note').values({ chat: 'c1', body: 'from source' }));
  await sourceFeature.db().run(sourceFeature.db().kysely.insertInto('note').values({ chat: 'c2', body: 'ignored' }));

  const exported = await sourceHost.exportData();
  await targetHost.importData('notes', exported.notes, new Set(['c1']), identityShift);
  assert.deepEqual(await bodiesInFeature(targetFeature.db()), ['c1:from source']);

  const srcApp = createTestDb();
  migrateDatabase(srcApp);
  srcApp.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('c1', 'T', 'm', 1, 1)").run();
  const out = join(sourceDir, 'export.zip');
  await exportAll({ db: wrapTestDb(srcApp), dir: sourceDir, workspaceRoot: sourceDir, appVersion: '1.0', out, features: exported });

  const dstApp = createTestDb();
  migrateDatabase(dstApp);
  const imported: Record<string, unknown> = {};
  await applyImport({
    db: wrapTestDb(dstApp),
    path: out,
    dir: targetDir,
    workspaceRoot: targetDir,
    importFeature: async (id, data) => {
      imported[id] = data;
    }
  });
  assert.ok(Array.isArray(imported.notes));

  await sourceHost.dispose();
  await targetHost.dispose();
});
