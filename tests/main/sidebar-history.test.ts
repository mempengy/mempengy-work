import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../src/main/migrations';
import { ThreadStore } from '../../src/main/db';

test('sidebar pages preserve order across timestamp ties and exclude private threads', (context) => {
  const db = new DatabaseSync(':memory:');
  context.after(() => db.close());
  migrateDatabase(db);
  const threads = new ThreadStore(db);
  for (let i = 0; i < 106; i++) {
    threads.create(null, '', { title: `Meeting ${i}` });
  }

  db.exec("UPDATE threads SET updated_at = 1; UPDATE threads SET kind='agent',title='Private' WHERE title='Meeting 4'");
  const first = threads.page(0, 50);
  const second = threads.page(50, 50);
  const third = threads.page(100, 50);
  assert.deepEqual([first.more, second.more, third.more], [true, true, false]);
  assert.equal(third.rows.length, 5);
  assert.deepEqual([...first.rows, ...second.rows, ...third.rows], threads.list());
  assert.deepEqual(threads.searchTitles('Private', 'work'), []);
});

test('title search finds older chats by word prefixes and tracks renames, mode and deletion', (context) => {
  const db = new DatabaseSync(':memory:');
  context.after(() => db.close());
  migrateDatabase(db);
  const threads = new ThreadStore(db);
  const oldest = threads.create(null, '', { title: 'Café recipes' });
  threads.create(null, '', { title: 'Cafe recipes', mode: 'code' });
  threads.create(null, '', { title: 'Unrelated' });
  assert.equal(threads.page(0, 1).rows[0].title, 'Unrelated');
  assert.deepEqual(threads.searchTitles('rec caf', 'work'), [oldest]);
  db.prepare('UPDATE threads SET title=? WHERE id=?').run('Revised plan', oldest.id);
  assert.deepEqual(threads.searchTitles('rec caf', 'work'), []);
  assert.equal(threads.searchTitles('rev pla', 'work')[0].id, oldest.id);
  db.prepare('DELETE FROM threads WHERE id=?').run(oldest.id);
  assert.equal(db.prepare('SELECT * FROM thread_titles WHERE thread_id=?').get(oldest.id), undefined);
});
