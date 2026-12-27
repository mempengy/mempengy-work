import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../support/db-fixture';
import { migrateDatabase } from '../support/db-fixture';
import { ThreadStore } from '../../src/main/db';
import { wrapTestDb } from '../support/db-fixture';

test('sidebar pages preserve order across timestamp ties and exclude private threads', async (context) => {
  const db = createTestDb();
  context.after(() => db.close());
  migrateDatabase(db);
  const threads = new ThreadStore(wrapTestDb(db));
  for (let i = 0; i < 106; i++) {
    await threads.create(null, '', { title: `Meeting ${i}` });
  }

  db.exec("UPDATE threads SET updated_at = 1; UPDATE threads SET kind='agent',title='Private' WHERE title='Meeting 4'");
  const first = await threads.page(0, 50);
  const second = await threads.page(50, 50);
  const third = await threads.page(100, 50);
  assert.deepEqual([first.more, second.more, third.more], [true, true, false]);
  assert.equal(third.rows.length, 5);
  assert.deepEqual([...first.rows, ...second.rows, ...third.rows], await threads.list());
  assert.deepEqual(await threads.searchTitles('Private', 'work'), []);
});

test('title search finds older chats by word prefixes and tracks renames, mode and deletion', async (context) => {
  const db = createTestDb();
  context.after(() => db.close());
  migrateDatabase(db);
  const threads = new ThreadStore(wrapTestDb(db));
  const oldest = await threads.create(null, '', { title: 'Café recipes' });
  const codeChat = await threads.create(null, '', { title: 'Cafe recipes', mode: 'code' });
  const newest = await threads.create(null, '', { title: 'Unrelated' });
  // Chats made in the same millisecond tie on time, so the order this test relies on is set outright.
  const setUpdatedAt = db.prepare('UPDATE threads SET updated_at=? WHERE id=?');
  [oldest, codeChat, newest].forEach((thread, order) => setUpdatedAt.run(order + 1, thread.id));
  assert.equal((await threads.page(0, 1)).rows[0].title, 'Unrelated');
  const matches = await threads.searchTitles('rec caf', 'work');
  assert.deepEqual(
    matches.map((thread) => thread.id),
    [oldest.id]
  );
  db.prepare('UPDATE threads SET title=? WHERE id=?').run('Revised plan', oldest.id);
  assert.deepEqual(await threads.searchTitles('rec caf', 'work'), []);
  assert.equal((await threads.searchTitles('rev pla', 'work'))[0].id, oldest.id);
  // The title index is keyed by the chat's rowid, and deleting the chat takes its row out.
  const { rowid } = db.prepare('SELECT rowid FROM threads WHERE id=?').get(oldest.id) as { rowid: number };
  assert.notEqual(db.prepare('SELECT rowid FROM thread_titles_fts WHERE rowid=?').get(rowid), undefined);
  db.prepare('DELETE FROM threads WHERE id=?').run(oldest.id);
  assert.equal(db.prepare('SELECT rowid FROM thread_titles_fts WHERE rowid=?').get(rowid), undefined);
});
