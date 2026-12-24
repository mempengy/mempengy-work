import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../src/main/migrations';
import { ArtifactStore } from '../../src/main/artifacts';
import { CommentStore } from '../../src/main/comments';
import type { LostComment } from '../../src/main/comment-follow';

const TEXT = '# Plan\n\nWe estimate 1,340 engineering hours.\n\nThe rollout takes two quarters.\n';

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const artifacts = new ArtifactStore(db);
  const comments = new CommentStore(db);
  const doc = artifacts.create('t1', 'Plan', TEXT);
  const comment = comments.add('t1', doc.id, { quote: '1,340 engineering hours', body: 'Is this right?', author: 'user' });
  const quote = () => comments.list('t1', doc.id)[0].quote;

  return { artifacts, comments, doc, comment, quote };
}

test("a comment follows the user's save", () => {
  const { artifacts, doc, quote } = setup();
  artifacts.save('t1', doc.id, TEXT.replace('1,340', '1,500'), TEXT);
  assert.equal(quote(), '1,500 engineering hours');
});

test("a comment follows an agent's edit, and a restored version", () => {
  const { artifacts, doc, quote } = setup();
  artifacts.edit('t1', doc.id, { edits: [{ oldText: 'engineering hours', newText: 'developer hours' }] });
  assert.equal(quote(), '1,340 developer hours');
  const [version] = artifacts.versions('t1', doc.id);
  artifacts.restore('t1', doc.id, version.id);
  assert.equal(quote(), '1,340 engineering hours');
});

test('a write that takes the words away says so, and undoing it brings the comment back', () => {
  const { artifacts, doc, comment, quote } = setup();
  const lost: LostComment[] = [];
  const without = TEXT.replace('We estimate 1,340 engineering hours.', 'Sizing is still open.');
  artifacts.write('t1', doc.id, { markdown: without, onLost: (found) => lost.push(...found) });
  assert.deepEqual(lost, [{ id: comment.id, quote: '1,340 engineering hours' }]);
  assert.equal(quote(), '1,340 engineering hours');
  artifacts.write('t1', doc.id, { markdown: TEXT });
  assert.equal(quote(), '1,340 engineering hours');
});

test('an anchor seen for other words is not stored', () => {
  const { artifacts, comments, doc, comment } = setup();
  artifacts.save('t1', doc.id, TEXT.replace('1,340', '1,500'), TEXT);
  const moved = comments.list('t1', doc.id)[0].anchor!;
  comments.setAnchor('t1', comment.id, { ...moved, offset: 999 }, '1,340 engineering hours');
  assert.equal(comments.list('t1', doc.id)[0].anchor!.offset, moved.offset);
});
