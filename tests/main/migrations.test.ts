import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateDatabase } from '../../src/main/migrations';
import { openStores } from '../support/stores';

const names = (db: DatabaseSync) => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name);
const columns = (db: DatabaseSync, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name);

test('a new database gets every table, and running again changes nothing', () => {
  const db = new DatabaseSync(':memory:');
  migrateDatabase(db);
  migrateDatabase(db);
  for (const toolName of ['threads', 'items', 'items_fts', 'projects', 'workspaces', 'artifacts', 'comments', 'lg_checkpoints']) {
    assert.ok(names(db).includes(toolName), toolName);
  }
});

test('a database from before Drizzle upgrades in place and keeps its data', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'mig-')), 'old.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace TEXT, model TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    INSERT INTO threads VALUES ('t1', 'Old chat', '/w', 'm', 1, 1);`);
  old.close();
  const { db } = openStores(file);
  assert.ok(columns(db, 'threads').includes('workspace_id'));
  assert.equal((db.prepare("SELECT title FROM threads WHERE id = 't1'").get() as { title: string }).title, 'Old chat');
});

test('a database that already has the old version table and search index is adopted without duplicating the index', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'mig-')), 'v2.db');
  const current = new DatabaseSync(file);
  // A database from before Drizzle has what the first two migrations create, and nothing later ones add.
  for (const step of ['20261220104350_baseline', '20261220104356_items_fts']) {
    current.exec(readFileSync(new URL(`../../drizzle/${step}/migration.sql`, import.meta.url), 'utf8'));
  }

  current.exec(`CREATE TABLE schema_versions (store TEXT PRIMARY KEY, version INTEGER NOT NULL);
    INSERT INTO threads (id, title, workspace, model, created_at, updated_at) VALUES ('t1', 'Old chat', NULL, 'm', 1, 1);
    INSERT INTO items (thread_id, kind, json, at) VALUES ('t1', 'user', '{"text":"remember the pangolin"}', 1);`);
  current.close();
  const { db, transcripts } = openStores(file);
  assert.ok(!names(db).includes('schema_versions'));
  assert.deepEqual(
    (await transcripts.search('pangol')).map((hit) => hit.threadId),
    ['t1']
  );
  assert.equal((db.prepare('SELECT COUNT(*) n FROM items_fts').get() as { n: number }).n, 1);
});

test('chats written before the search index existed are indexed on upgrade', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'mig-')), 'v1.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace TEXT, model TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, project_id TEXT, parent_thread_id TEXT, workspace_id TEXT);
    CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, kind TEXT NOT NULL, json TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE schema_versions (store TEXT PRIMARY KEY, version INTEGER NOT NULL);
    INSERT INTO schema_versions VALUES ('threads', 1);
    INSERT INTO threads (id, title, workspace, model, created_at, updated_at) VALUES ('t1', 'Old chat', NULL, 'm', 1, 1);
    INSERT INTO items (thread_id, kind, json, at) VALUES ('t1', 'user', '{"text":"remember the pangolin"}', 1);`);
  old.close();
  const { transcripts } = openStores(file);
  assert.deepEqual(
    (await transcripts.search('pangol')).map((hit) => hit.threadId),
    ['t1']
  );
});
