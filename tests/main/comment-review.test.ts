import { test } from 'node:test';
import { wrapSqliteDatabase } from '../../src/main/persistence/sqlite-dialect';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../src/main/migrations';
import { ArtifactStore } from '../../src/main/artifacts';
import { CommentStore } from '../../src/main/comments';

async function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const store = new ArtifactStore(wrapSqliteDatabase(db));
  const document = (await store.create('t1', 'Plan', '# Plan\n\nThe price is high.\n'));

  return { comments: new CommentStore(wrapSqliteDatabase(db)), document };
}

test('an agent cannot resolve a comment the user started, and can resolve one an agent started', async () => {
  const { comments, document } = await setup();
  const mine = (await comments.add('t1', document.id, { quote: 'price', body: 'Why?', author: 'user' }));
  await assert.rejects(() => comments.resolveByAgent('t1', mine.id), /only they resolve it/);
  assert.equal((await comments.list('t1'))[0].resolved, false);

  const theirs = (await comments.add('t1', document.id, { quote: 'high', body: 'Source?', author: 'persona' }));
  (await comments.resolveByAgent('t1', theirs.id));
  assert.equal((await comments.list('t1'))[1].resolved, true);
});

test('a thread can be moved to new wording, and wording that is not there leaves it where it was', async () => {
  const { comments, document } = await setup();
  const thread = (await comments.add('t1', document.id, { quote: 'The price is high.', body: 'Soften', author: 'user' }));
  await assert.rejects(() => comments.move('t1', thread.id, 'Not in there'), /not in the document/);
  assert.equal((await comments.list('t1'))[0].quote, 'The price is high.');

  (await comments.move('t1', thread.id, 'price is'));
  const [moved] = (await comments.list('t1'));
  assert.equal(moved.quote, 'price is');
  assert.ok(moved.anchor);
});
