import { test } from 'node:test';
import { wrapSqliteDatabase } from '../../src/main/persistence/sqlite-dialect';
import { saveText } from './save-text';
import { editText } from './edit-text';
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

  return { db, store: new ArtifactStore(wrapSqliteDatabase(db)), comments: new CommentStore(wrapSqliteDatabase(db)) };
}

test('a comment stored with the old author agent reads back as the persona', async () => {
  const { db, comments } = await setup();
  const doc = await new ArtifactStore(wrapSqliteDatabase(db)).create('t1', 'Plan', '# Plan\n\nText');
  db.prepare("INSERT INTO comments (thread_id, doc_id, body, author, created_at) VALUES ('t1', ?, 'old', 'agent', 1)").run(doc.id);
  assert.equal((await comments.list('t1', doc.id))[0].author, 'persona');
});

test('a comment written by the user reads back as the user', async () => {
  const { comments, store } = await setup();
  const doc = (await store.create('t1', 'Plan', '# Plan\n\nText'));
  const comment = (await comments.add('t1', doc.id, { quote: 'Text', body: 'hello', author: 'user' }));
  assert.equal(comment.author, 'user');
  assert.equal((await comments.list('t1', doc.id))[0].author, 'user');
});

test('a new artifact has actor persona', async () => {
  const { store } = await setup();
  const doc = (await store.create('t1', 'Plan', '# Plan'));
  assert.equal(doc.actor, 'persona');
  assert.equal((await store.get('t1', doc.id))!.actor, 'persona');
});

test('a version keeps the actor of the text it held', async () => {
  const { store } = await setup();
  const doc = (await store.create('t1', 'Plan', '# Plan\n\nOne'));
  (await store.write('t1', doc.id, { markdown: '# Plan\n\nTwo' }));
  const versions = (await store.versions('t1', doc.id));
  assert.equal(versions.length, 1);
  assert.equal(versions[0].actor, 'persona');
});

test('an agent write records the actor it was given, and the default is the persona', async () => {
  const { store } = await setup();
  const doc = (await store.create('t1', 'Plan', '# Plan\n\nOne', { kind: 'doc', actor: 'agent:m1' }));
  assert.equal(doc.actor, 'agent:m1');
  const next = (await editText(store, 't1', doc.id, [{ oldText: 'One', newText: 'Two' }]));
  assert.equal(next.actor, 'persona');
  assert.equal((await store.get('t1', doc.id))!.actor, 'persona');
});

test('a user save is recorded as the user, and the earlier text keeps the agent that wrote it', async () => {
  const { store } = await setup();
  const doc = (await store.create('t1', 'Plan', '# Plan\n\nOne', { kind: 'doc', actor: 'agent:m1' }));
  const saved = (await saveText(store, 't1', doc.id, '# Plan\n\nTwo'))!;
  assert.equal(saved.actor, 'user');
  assert.equal((await store.versions('t1', doc.id))[0].actor, 'agent:m1');
});

test('each change tells the window the chat, artifact, version and actor', async () => {
  const { store } = await setup();
  const seen: [string, number, number, string][] = [];
  store.onChange = (threadId, id, version, actor) => seen.push([threadId, id, version, actor]);
  const doc = (await store.create('t1', 'Plan', '# Plan\n\nOne', { kind: 'doc', actor: 'agent:m1' }));
  (await editText(store, 't1', doc.id, [{ oldText: 'One', newText: 'Two' }]));
  (await saveText(store, 't1', doc.id, '# Plan\n\nThree'));
  assert.deepEqual(seen, [
    ['t1', doc.id, 1, 'agent:m1'],
    ['t1', doc.id, 2, 'persona'],
    ['t1', doc.id, 2, 'user']
  ]);
});

test("the document list says who made each one, so the window can leave an expert's work alone", async () => {
  const { store } = await setup();
  const mine = (await store.create('t1', 'Mine', '# Mine\n\nText'));
  const theirs = (await store.create('t1', 'Theirs', '# Theirs\n\nText', { kind: 'doc', actor: 'agent:m1' }));
  const list = (await store.list('t1'));
  assert.equal(list.find((document) => document.id === mine.id)?.actor, 'persona');
  assert.equal(list.find((document) => document.id === theirs.id)?.actor, 'agent:m1');
});
