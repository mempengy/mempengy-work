import { wrapSqliteDatabase } from '../../src/main/persistence/sqlite-dialect';
import type { FeatureDb } from '../../src/main/contrib-host/feature-database';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sql } from 'kysely';
import { DatabaseSync } from 'node:sqlite';
import { createFeatureHost, type HostDeps } from '../../src/main/contrib-host/host';
import { openFeatureDatabase, localFeatureDatabases } from '../../src/main/persistence/sqlite-features';
import type { MainFeature } from '../../src/main/contrib-host/types';
import { exportAll } from '../../src/main/transfer/export';
import { migrateDatabase } from '../../src/main/migrations';
import { applyImport } from '../../src/main/transfer/import';

const STEPS = ['CREATE TABLE note (chat TEXT NOT NULL, body TEXT NOT NULL)', 'CREATE INDEX note_chat ON note (chat)'];

const hostDeps = (dir: string): HostDeps => ({
  settingsDir: join(dir, 'settings'),
  dataDir: join(dir, 'data'),
  openDatabase: localFeatureDatabases(join(dir, 'databases')),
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

  return {
    manifest: { id: 'notes', tools: {} },
    db: () => db!,
    async setup(context) {
      db = await context.database<{ note: { chat: string; body: string } }>(STEPS);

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
const version = async (db: FeatureDb<Notes>) => (await sql<{ user_version: number }>`PRAGMA user_version`.execute(db.kysely)).rows[0].user_version;

/** An import into an app with nothing of its own: nothing moves. */
const identityShift = { artifact: (id: number) => id, comment: (id: number) => id, links: (text: string) => text };

test('a feature database is made once, migrated step by step, and kept between starts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feature-db-'));
  const path = join(dir, 'x', 'feature.db');
  const first = await openFeatureDatabase<Notes>(path, STEPS.slice(0, 1));
  await first.kysely.insertInto('note').values({ chat: 'a', body: 'kept' }).execute();
  await first.close();

  const second = await openFeatureDatabase<Notes>(path, STEPS);
  assert.deepEqual(await bodiesInFeature(second), ['a:kept']);
  assert.equal(await version(second), 2);
  await second.close();
});

test('a step that fails leaves the database where it was', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feature-db-'));
  const path = join(dir, 'feature.db');
  await assert.rejects(() => openFeatureDatabase(path, [STEPS[0], 'CREATE TABLE broken (']));
  const db = await openFeatureDatabase<Notes>(path, [STEPS[0]]);
  assert.equal(await version(db), 1);
  await db.close();
});

test('a database made by a newer build is refused, not read wrongly', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'feature-db-')), 'feature.db');
  await (await openFeatureDatabase(path, STEPS)).close();
  await assert.rejects(() => openFeatureDatabase(path, STEPS.slice(0, 1)), /newer version/);
});

const bodiesInFeature = async (db: FeatureDb<{ note: { chat: string; body: string } }>) =>
  (await db.all(db.kysely.selectFrom('note').select(['chat', 'body']).orderBy('chat', 'asc'))).map((row) => `${row.chat}:${row.body}`);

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

test('a feature that fails to export or import does not stop the others', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feature-db-'));
  const broken: MainFeature = {
    manifest: { id: 'broken', tools: {} },
    setup: () => ({
      exportData: () => {
        throw new Error('no');
      },
      importData: () => {
        throw new Error('no');
      }
    })
  };
  const host = await createFeatureHost([broken, notesFeature()], hostDeps(dir));
  assert.deepEqual(Object.keys(await host.exportData()), ['notes']);
  await host.importData('broken', {}, new Set(), identityShift);
  await host.importData('unknown', {}, new Set(), identityShift);
});

test("a feature's data travels in an export and comes back for the chats that were imported, and no others", async () => {
  const source = mkdtempSync(join(tmpdir(), 'feature-db-'));
  const sourceFeature = notesFeature();
  const sourceHost = await createFeatureHost([sourceFeature], hostDeps(source));
  const srcFeatureDb = sourceFeature.db();
  await srcFeatureDb.run(srcFeatureDb.kysely.insertInto('note').values({ chat: 't1', body: 'from the file' }));
  await srcFeatureDb.run(srcFeatureDb.kysely.insertInto('note').values({ chat: 't2', body: 'this chat is already there' }));
  const sourceDb = new DatabaseSync(':memory:');
  migrateDatabase(sourceDb);
  for (const id of ['t1', 't2']) {
    sourceDb.prepare("INSERT INTO threads (id, title, model, created_at, updated_at, workspace) VALUES (?, 'Chat', 'm', 1, 2, '/x')").run(id);
  }

  const out = join(source, 'out.zip');
  await exportAll({
    db: wrapSqliteDatabase(sourceDb),
    dir: source,
    workspaceRoot: join(source, 'ws'),
    appVersion: 'test',
    out,
    features: await sourceHost.exportData()
  });

  const target = mkdtempSync(join(tmpdir(), 'feature-db-'));
  const targetFeature = notesFeature();
  const targetHost = await createFeatureHost([targetFeature], hostDeps(target));
  const targetDb = new DatabaseSync(':memory:');
  migrateDatabase(targetDb);
  targetDb.prepare("INSERT INTO threads (id, title, model, created_at, updated_at, workspace) VALUES ('t2', 'Chat', 'm', 1, 2, '/x')").run();
  await applyImport({
    path: out,
    db: wrapSqliteDatabase(targetDb),
    dir: target,
    workspaceRoot: join(target, 'ws'),
    importFeature: targetHost.importData
  });
  assert.deepEqual(await bodiesInFeature(targetFeature.db()), ['t1:from the file']);
});

test('what a feature says about a chat it made is asked of every feature, and one that throws is skipped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feature-db-'));
  const features: MainFeature[] = [
    {
      manifest: { id: 'broken', tools: {} },
      setup: () => ({
        describeChat: () => {
          throw new Error('no');
        }
      })
    },
    { manifest: { id: 'experts', tools: {} }, setup: () => ({ describeChat: (chatId) => (chatId === 'a' ? 'agent:Ada [idle]' : undefined) }) }
  ];
  const host = await createFeatureHost(features, hostDeps(dir));
  assert.equal(host.describeChat('a'), 'agent:Ada [idle]');
  assert.equal(host.describeChat('b'), undefined);
});
