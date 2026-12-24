import { test } from 'node:test';
import { saveText } from './save-text';
import { editText } from './edit-text';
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
  saveText(artifacts, 't1', doc.id, TEXT.replace('1,340', '1,500'));
  assert.equal(quote(), '1,500 engineering hours');
});

test("a comment follows an agent's edit, and a restored version", () => {
  const { artifacts, doc, quote } = setup();
  editText(artifacts, 't1', doc.id, [{ oldText: 'engineering hours', newText: 'developer hours' }]);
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
  saveText(artifacts, 't1', doc.id, TEXT.replace('1,340', '1,500'));
  const moved = comments.list('t1', doc.id)[0].anchor!;
  comments.setAnchor('t1', comment.id, { ...moved, offset: 999 }, '1,340 engineering hours');
  assert.equal(comments.list('t1', doc.id)[0].anchor!.offset, moved.offset);
});

const TWICE = '# Plan\n\nThe rollout takes two quarters.\n\nWe estimate 1,340 engineering hours.\n\nNote: 1,340 engineering hours is a guess.\n';

test('a comment stays on its block when the block is moved and its words are edited', () => {
  const { artifacts, comments, doc } = setup();
  const [title, hours, rollout] = artifacts.listBlocks('t1', doc.id);
  const comment = comments.list('t1', doc.id)[0];
  artifacts.applyBlocks('t1', doc.id, [{ kind: 'move', id: hours.id, after: rollout.id }]);
  assert.equal(comments.list('t1', doc.id)[0].quote, '1,340 engineering hours');
  artifacts.saveBlocks('t1', doc.id, [{ kind: 'update', id: hours.id, text: 'We now estimate 1,500 engineering hours.' }]);
  const [moved] = comments.list('t1', doc.id);
  assert.equal(moved.id, comment.id);
  assert.equal(moved.quote, '1,500 engineering hours');
  assert.ok(title);
});

test('a quote that stands in two blocks follows the one it was made on, not the other', () => {
  const { artifacts, comments } = setup();
  const twice = artifacts.create('t1', 'Twice', TWICE);
  const [, , , note] = artifacts.listBlocks('t1', twice.id);
  comments.add('t1', twice.id, {
    quote: '1,340 engineering hours',
    body: 'On the note.',
    author: 'user',
    anchor: { prefix: 'Note:', suffix: 'is a guess.', offset: TWICE.indexOf('Note:') + 6, copies: 2 }
  });
  artifacts.saveBlocks('t1', twice.id, [
    { kind: 'update', id: note.id, text: 'Note: 1,340 engineering hours is only a guess.' },
    { kind: 'insert', after: null, text: 'Intro with 1,340 engineering hours too.' }
  ]);
  const [followed] = comments.list('t1', twice.id);
  const text = artifacts.get('t1', twice.id)!.markdown;
  const quoted = text.indexOf('1,340 engineering hours', text.indexOf('Note:'));
  assert.equal(followed.quote, '1,340 engineering hours');
  assert.ok(followed.anchor!.prefix.endsWith('note'), `anchor should be on the note, got "${followed.anchor!.prefix}"`);
  assert.ok(quoted > 0);
});
