import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../src/main/migrations';
import { ArtifactStore } from '../../src/main/artifacts';

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();

  return new ArtifactStore(db);
}

const THREE = '# Plan\n\nAlpha\n\nBeta\n\nGamma\n';

test('two writes on different paragraphs both land when the second was based on an older version', () => {
  const store = setup();
  const doc = store.create('t1', 'Plan', THREE);
  store.write('t1', doc.id, undefined, '# Plan\n\nAlpha\n\nBeta two\n\nGamma\n');
  const next = store.write('t1', doc.id, undefined, '# Plan\n\nAlpha\n\nBeta\n\nGamma three\n', undefined, { baseVersion: 1 });
  assert.equal(next.markdown, '# Plan\n\nAlpha\n\nBeta two\n\nGamma three\n');
});

test('a user edit saved after the agent read the text is kept by the agent write', () => {
  const store = setup();
  const doc = store.create('t1', 'Plan', THREE);
  store.save('t1', doc.id, '# Plan\n\nAlpha by user\n\nBeta\n\nGamma\n');
  const next = store.write('t1', doc.id, undefined, '# Plan\n\nAlpha\n\nBeta\n\nGamma agent\n', undefined, { baseVersion: 1 });
  assert.equal(next.markdown, '# Plan\n\nAlpha by user\n\nBeta\n\nGamma agent\n');
});

test('a flow written from an old version is refused, and the message says to read again', () => {
  const store = setup();
  const flow = store.create('t1', 'Flow', '{"nodes":[]}', 'flow');
  store.write('t1', flow.id, undefined, '{"nodes":[1]}', 'flow');
  assert.throws(() => store.write('t1', flow.id, undefined, '{"nodes":[2]}', 'flow', { baseVersion: 1 }), /changed since you read it/);
  assert.equal(store.get('t1', flow.id)!.markdown, '{"nodes":[1]}');
});

test('a write based on the current version with no user edits replaces the text exactly', () => {
  const store = setup();
  const doc = store.create('t1', 'Plan', THREE);
  const next = store.write('t1', doc.id, undefined, '# Plan\n\nReplaced\n', undefined, { baseVersion: 1 });
  assert.equal(next.markdown, '# Plan\n\nReplaced\n');
});

test('a base version that does not exist yet is refused', () => {
  const store = setup();
  const doc = store.create('t1', 'Plan', THREE);
  assert.throws(() => store.write('t1', doc.id, undefined, '# Plan\n', undefined, { baseVersion: 5 }), /does not exist; it is at version 1/);
});

test('the version row made by a write has the actor of the text it replaced', () => {
  const store = setup();
  const doc = store.create('t1', 'Plan', THREE, 'doc', { actor: 'member:m1' });
  store.write('t1', doc.id, undefined, '# Plan\n', undefined, { actor: 'persona' });
  assert.equal(store.versions('t1', doc.id)[0].actor, 'member:m1');
});

test("the user's save of a flow based on an older text is not written, and returns what is stored", () => {
  const store = setup();
  const flow = store.create('t1', 'Flow', '{"nodes":[]}', 'flow');
  store.write('t1', flow.id, undefined, '{"nodes":[1]}', 'flow');
  assert.equal(store.save('t1', flow.id, '{"nodes":[2]}', '{"nodes":[]}')!.markdown, '{"nodes":[1]}');
  assert.equal(store.get('t1', flow.id)!.markdown, '{"nodes":[1]}');
  assert.equal(store.save('t1', flow.id, '{"nodes":[2]}', '{"nodes":[1]}')!.markdown, '{"nodes":[2]}');
});
