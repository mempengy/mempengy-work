import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../src/main/migrations';
import { ArtifactStore } from '../../src/main/artifacts';
import { CommentStore } from '../../src/main/comments';

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const store = new ArtifactStore(db);
  const document = store.create('t1', 'Plan', '# Plan\n\nThe price is high.\n');

  return { comments: new CommentStore(db), document };
}

test('an agent cannot resolve a comment the user started, and can resolve one an agent started', () => {
  const { comments, document } = setup();
  const mine = comments.add('t1', document.id, { quote: 'price', body: 'Why?', author: 'user' });
  assert.throws(() => comments.resolveByAgent('t1', mine.id), /only they resolve it/);
  assert.equal(comments.list('t1')[0].resolved, false);

  const theirs = comments.add('t1', document.id, { quote: 'high', body: 'Source?', author: 'persona' });
  comments.resolveByAgent('t1', theirs.id);
  assert.equal(comments.list('t1')[1].resolved, true);
});

test('a thread can be moved to new wording, and wording that is not there leaves it where it was', () => {
  const { comments, document } = setup();
  const thread = comments.add('t1', document.id, { quote: 'The price is high.', body: 'Soften', author: 'user' });
  assert.throws(() => comments.move('t1', thread.id, 'Not in there'), /not in the document/);
  assert.equal(comments.list('t1')[0].quote, 'The price is high.');

  comments.move('t1', thread.id, 'price is');
  const [moved] = comments.list('t1');
  assert.equal(moved.quote, 'price is');
  assert.ok(moved.anchor);
});
