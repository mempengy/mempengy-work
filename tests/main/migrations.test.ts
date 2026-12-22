import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrateDatabase } from '../../src/main/migrations'
import { ThreadStore } from '../../src/main/db'

const names = (db: DatabaseSync) => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name)
const columns = (db: DatabaseSync, t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name)

test('a new database gets every table, and running again changes nothing', () => {
  const db = new DatabaseSync(':memory:')
  migrateDatabase(db)
  migrateDatabase(db)
  for (const t of ['threads', 'items', 'items_fts', 'projects', 'workspaces', 'artifacts', 'comments', 'lg_checkpoints']) assert.ok(names(db).includes(t), t)
})

test('a database from before Drizzle upgrades in place and keeps its data', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'mig-')), 'old.db')
  const old = new DatabaseSync(file)
  old.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace TEXT, model TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    INSERT INTO threads VALUES ('t1', 'Old chat', '/w', 'm', 1, 1);`)
  old.close()
  const store = new ThreadStore(file)
  assert.ok(columns(store.db, 'threads').includes('workspace_id'))
  assert.equal((store.db.prepare("SELECT title FROM threads WHERE id = 't1'").get() as any).title, 'Old chat')
})

test('a database that already has the old version table and search index is adopted without duplicating the index', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'mig-')), 'v2.db')
  const current = new DatabaseSync(file)
  migrateDatabase(current)
  // This stands in for a database from before Drizzle, so it must not have columns that later migrations add.
  current.exec('ALTER TABLE artifacts DROP COLUMN bytes; ALTER TABLE artifacts DROP COLUMN format; ALTER TABLE artifacts DROP COLUMN actor; ALTER TABLE artifact_versions DROP COLUMN bytes; ALTER TABLE artifact_versions DROP COLUMN actor; DROP TABLE workers; DROP TABLE token_usage; DROP TABLE artifact_claims; DROP TABLE hats; DROP TABLE huddle_teams; DROP TABLE huddle_inbox; DROP TABLE huddle_messages; DROP TABLE huddle_members; DROP TABLE huddles; ALTER TABLE threads DROP COLUMN mode; ALTER TABLE threads DROP COLUMN plan; ALTER TABLE threads DROP COLUMN permission; ALTER TABLE projects DROP COLUMN mode; ALTER TABLE projects DROP COLUMN allowed_commands; ALTER TABLE projects DROP COLUMN extra_folders;')
  current.exec(`CREATE TABLE schema_versions (store TEXT PRIMARY KEY, version INTEGER NOT NULL);
    DROP TABLE __drizzle_migrations;
    INSERT INTO threads (id, title, workspace, model, created_at, updated_at) VALUES ('t1', 'Old chat', NULL, 'm', 1, 1);
    INSERT INTO items (thread_id, kind, json, at) VALUES ('t1', 'user', '{"text":"remember the pangolin"}', 1);`)
  current.close()
  const store = new ThreadStore(file)
  assert.ok(!names(store.db).includes('schema_versions'))
  assert.deepEqual(store.search('pangol').map((h) => h.threadId), ['t1'])
  assert.equal((store.db.prepare('SELECT COUNT(*) n FROM items_fts').get() as any).n, 1)
})

test('chats written before the search index existed are indexed on upgrade', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'mig-')), 'v1.db')
  const old = new DatabaseSync(file)
  old.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace TEXT, model TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, project_id TEXT, parent_thread_id TEXT, workspace_id TEXT);
    CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, kind TEXT NOT NULL, json TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE schema_versions (store TEXT PRIMARY KEY, version INTEGER NOT NULL);
    INSERT INTO schema_versions VALUES ('threads', 1);
    INSERT INTO threads (id, title, workspace, model, created_at, updated_at) VALUES ('t1', 'Old chat', NULL, 'm', 1, 1);
    INSERT INTO items (thread_id, kind, json, at) VALUES ('t1', 'user', '{"text":"remember the pangolin"}', 1);`)
  old.close()
  const store = new ThreadStore(file)
  assert.deepEqual(store.search('pangol').map((h) => h.threadId), ['t1'])
})
