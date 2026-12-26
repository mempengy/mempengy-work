import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createFeatureHost, type HostDeps } from '../../src/main/contrib-host/host';
import { openFeatureDatabase, type FeatureDb } from '../../src/main/contrib-host/feature-database';
import type { MainFeature } from '../../src/main/contrib-host/types';
import { exportAll } from '../../src/main/transfer/export';
import { migrateDatabase } from '../../src/main/migrations';
import { applyImport } from '../../src/main/transfer/import';

const STEPS = ['CREATE TABLE note (chat TEXT NOT NULL, body TEXT NOT NULL)', 'CREATE INDEX note_chat ON note (chat)'];

const hostDeps = (dir: string): HostDeps => ({
  settingsDir: join(dir, 'settings'),
  dataDir: join(dir, 'data'),
  databaseDir: join(dir, 'databases'),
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
    setup(context) {
      db = context.database<{ note: { chat: string; body: string } }>(STEPS);

      return {
        onThreadDeleted: (chatId) => void db!.run(db!.kysely.deleteFrom('note').where('chat', '=', chatId)),
        sweepOrphans: (live) => {
          for (const { chat } of db!.all(db!.kysely.selectFrom('note').select('chat').distinct())) {
            if (!live.has(chat)) {
              db!.run(db!.kysely.deleteFrom('note').where('chat', '=', chat));
            }
          }
        },
        exportData: () => db!.all(db!.kysely.selectFrom('note').select(['chat', 'body'])),
        importData: (exported, importedChatIds) => {
          for (const row of exported as { chat: string; body: string }[]) {
            if (importedChatIds.has(row.chat)) {
              db!.run(db!.kysely.insertInto('note').values({ chat: row.chat, body: row.body }));
            }
          }
        }
      };
    }
  };
}

const bodiesIn = (db: DatabaseSync) =>
  (db.prepare('SELECT chat, body FROM note ORDER BY chat').all() as { chat: string; body: string }[]).map((row) => `${row.chat}:${row.body}`);

/** An import into an app with nothing of its own: nothing moves. */
const identityShift = { artifact: (id: number) => id, comment: (id: number) => id, links: (text: string) => text };

test('a feature database is made once, migrated step by step, and kept between starts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'feature-db-'));
  const path = join(dir, 'x', 'feature.db');
  const first = openFeatureDatabase(path, STEPS.slice(0, 1));
  first.prepare('INSERT INTO note VALUES (?, ?)').run('a', 'kept');
  first.close();

  const second = openFeatureDatabase(path, STEPS);
  assert.deepEqual(bodiesIn(second), ['a:kept']);
  assert.equal(Number((second.prepare('PRAGMA user_version').get() as { user_version: number }).user_version), 2);
  second.close();
});

test('a step that fails leaves the database where it was', () => {
  const dir = mkdtempSync(join(tmpdir(), 'feature-db-'));
  const path = join(dir, 'feature.db');
  assert.throws(() => openFeatureDatabase(path, [STEPS[0], 'CREATE TABLE broken (']));
  const db = openFeatureDatabase(path, [STEPS[0]]);
  assert.equal(Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version), 1);
  db.close();
});

test('a database made by a newer build is refused, not read wrongly', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'feature-db-')), 'feature.db');
  openFeatureDatabase(path, STEPS).close();
  assert.throws(() => openFeatureDatabase(path, STEPS.slice(0, 1)), /newer version/);
});

const bodiesInFeature = (db: FeatureDb<{ note: { chat: string; body: string } }>) =>
  db.all(db.kysely.selectFrom('note').select(['chat', 'body']).orderBy('chat', 'asc')).map((row) => `${row.chat}:${row.body}`);

test('the host gives a feature one database, and removes what a deleted or missing chat left', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feature-db-'));
  const feature = notesFeature();
  const host = createFeatureHost([feature], hostDeps(dir));
  const db = feature.db();
  db.run(db.kysely.insertInto('note').values({ chat: 'a', body: 'one' }));
  db.run(db.kysely.insertInto('note').values({ chat: 'b', body: 'two' }));
  db.run(db.kysely.insertInto('note').values({ chat: 'c', body: 'three' }));

  await host.threadDeleted('a');
  assert.deepEqual(bodiesInFeature(db), ['b:two', 'c:three']);
  await host.sweepOrphans(new Set(['b']));
  assert.deepEqual(bodiesInFeature(db), ['b:two']);
  host.dispose();
  assert.throws(() => db.all(db.kysely.selectFrom('note').select('chat')), 'the database is closed with the app');
});

test('a feature that fails to export or import does not stop the others', () => {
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
  const host = createFeatureHost([broken, notesFeature()], hostDeps(dir));
  assert.deepEqual(Object.keys(host.exportData()), ['notes']);
  host.importData('broken', {}, new Set(), identityShift);
  host.importData('unknown', {}, new Set(), identityShift);
});

test("a feature's data travels in an export and comes back for the chats that were imported, and no others", async () => {
  const source = mkdtempSync(join(tmpdir(), 'feature-db-'));
  const sourceFeature = notesFeature();
  const sourceHost = createFeatureHost([sourceFeature], hostDeps(source));
  const srcFeatureDb = sourceFeature.db();
  srcFeatureDb.run(srcFeatureDb.kysely.insertInto('note').values({ chat: 't1', body: 'from the file' }));
  srcFeatureDb.run(srcFeatureDb.kysely.insertInto('note').values({ chat: 't2', body: 'this chat is already there' }));
  const sourceDb = new DatabaseSync(':memory:');
  migrateDatabase(sourceDb);
  for (const id of ['t1', 't2']) {
    sourceDb.prepare("INSERT INTO threads (id, title, model, created_at, updated_at, workspace) VALUES (?, 'Chat', 'm', 1, 2, '/x')").run(id);
  }

  const out = join(source, 'out.zip');
  await exportAll({ db: sourceDb, dir: source, workspaceRoot: join(source, 'ws'), appVersion: 'test', out, features: sourceHost.exportData() });

  const target = mkdtempSync(join(tmpdir(), 'feature-db-'));
  const targetFeature = notesFeature();
  const targetHost = createFeatureHost([targetFeature], hostDeps(target));
  const targetDb = new DatabaseSync(':memory:');
  migrateDatabase(targetDb);
  targetDb.prepare("INSERT INTO threads (id, title, model, created_at, updated_at, workspace) VALUES ('t2', 'Chat', 'm', 1, 2, '/x')").run();
  await applyImport({
    path: out,
    db: targetDb,
    dir: target,
    workspaceRoot: join(target, 'ws'),
    importFeature: targetHost.importData
  });
  assert.deepEqual(bodiesInFeature(targetFeature.db()), ['t1:from the file']);
});

test('what a feature says about a chat it made is asked of every feature, and one that throws is skipped', () => {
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
  const host = createFeatureHost(features, hostDeps(dir));
  assert.equal(host.describeChat('a'), 'agent:Ada [idle]');
  assert.equal(host.describeChat('b'), undefined);
});
