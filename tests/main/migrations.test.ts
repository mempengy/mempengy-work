import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { addColumn, columnsOf, migrate } from '../../src/main/migrations'

test('steps run once, in order, and only the new ones run later', () => {
  const db = new DatabaseSync(':memory:')
  const ran: number[] = []
  const steps = [(d: DatabaseSync) => (ran.push(1), d.exec('CREATE TABLE t (a)')), (d: DatabaseSync) => (ran.push(2), addColumn(d, 't', 'b', 'TEXT'))]
  migrate(db, 'x', steps.slice(0, 1))
  migrate(db, 'x', steps)
  migrate(db, 'x', steps)
  assert.deepEqual(ran, [1, 2])
  assert.deepEqual(columnsOf(db, 't'), ['a', 'b'])
})

test('stores are versioned apart', () => {
  const db = new DatabaseSync(':memory:')
  migrate(db, 'a', [(d) => d.exec('CREATE TABLE a (x)')])
  migrate(db, 'b', [(d) => d.exec('CREATE TABLE b (x)')])
  assert.equal((db.prepare('SELECT COUNT(*) n FROM schema_versions').get() as any).n, 2)
})

test('a database from a newer version is refused, not damaged', () => {
  const db = new DatabaseSync(':memory:')
  migrate(db, 'a', [() => {}, () => {}])
  assert.throws(() => migrate(db, 'a', [() => {}]), /newer version/)
})

test('addColumn is safe to repeat', () => {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE t (a)')
  addColumn(db, 't', 'b', 'TEXT')
  addColumn(db, 't', 'b', 'TEXT')
  assert.deepEqual(columnsOf(db, 't'), ['a', 'b'])
})

test('a database from before versioning upgrades in place and keeps its data', async () => {
  const { DatabaseSync: Db } = await import('node:sqlite')
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { ThreadStore } = await import('../../src/main/db')
  const file = join(mkdtempSync(join(tmpdir(), 'mig-')), 'old.db')
  const old = new Db(file)
  old.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace TEXT, model TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    INSERT INTO threads VALUES ('t1', 'Old chat', '/w', 'm', 1, 1);`)
  old.close()
  const store = new ThreadStore(file)
  assert.ok(columnsOf(store.db, 'threads').includes('workspace_id'))
  assert.equal((store.db.prepare("SELECT title FROM threads WHERE id = 't1'").get() as any).title, 'Old chat')
  assert.equal((store.db.prepare("SELECT version FROM schema_versions WHERE store = 'threads'").get() as any).version, 2)
})

test('chats written before the search index existed are indexed on upgrade', async () => {
  const { DatabaseSync: Db } = await import('node:sqlite')
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { ThreadStore } = await import('../../src/main/db')
  const file = join(mkdtempSync(join(tmpdir(), 'mig-')), 'v1.db')
  const old = new Db(file)
  old.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace TEXT, model TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, project_id TEXT, parent_thread_id TEXT, workspace_id TEXT);
    CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, kind TEXT NOT NULL, json TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE thread_meta (thread_id TEXT PRIMARY KEY, queue TEXT, usage TEXT);
    CREATE TABLE side_chats (thread_id TEXT PRIMARY KEY, source_type TEXT NOT NULL, source_label TEXT NOT NULL, quote TEXT NOT NULL);
    CREATE TABLE schema_versions (store TEXT PRIMARY KEY, version INTEGER NOT NULL);
    INSERT INTO schema_versions VALUES ('threads', 1);
    INSERT INTO threads VALUES ('t1', 'Old chat', NULL, 'm', 1, 1, NULL, NULL, NULL);
    INSERT INTO items (thread_id, kind, json, at) VALUES ('t1', 'user', '{"text":"remember the pangolin"}', 1);`)
  old.close()
  const store = new ThreadStore(file)
  assert.deepEqual(store.search('pangol').map((h) => h.threadId), ['t1'])
})
