import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../src/main/migrations';
import { openStores } from '../support/stores';

const names = (db: DatabaseSync) => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name);
const columns = (db: DatabaseSync, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name);

test('a new database gets every table including FTS5 indexes, and running again changes nothing', () => {
  const db = new DatabaseSync(':memory:');
  migrateDatabase(db);
  migrateDatabase(db);
  for (const table of ['threads', 'items', 'items_fts', 'thread_titles', 'artifacts_fts', 'projects', 'workspaces', 'artifacts', 'comments', 'lg_checkpoints', 'blobs', '_feature_migrations']) {
    assert.ok(names(db).includes(table), table);
  }
  assert.ok(columns(db, 'artifacts').includes('blob_key'));
  assert.ok(columns(db, 'artifact_versions').includes('blob_key'));
});

test('fresh install indexes chats written via TranscriptStore', async () => {
  const { threads, transcripts } = openStores();
  const chat = await threads.create(null, 'm', { title: 'Old chat' });
  await transcripts.appendUser(chat.id, 'remember the pangolin');
  assert.deepEqual(
    (await transcripts.search('pangol')).map((hit) => hit.threadId),
    [chat.id]
  );
});
