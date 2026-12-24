import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { BlockRefusal, DocBlockStore, renderBlocks } from '../../src/main/doc-blocks';
import { migrateDatabase } from '../../src/main/migrations';
import { splitBlocks } from '../../src/shared/block-merge';
import { positionBetween } from '../../src/shared/position-keys';

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  db.prepare("INSERT INTO artifacts (thread_id, title, markdown, version, updated_at) VALUES ('t1', 'Doc', '', 1, 1)").run();

  return { db, store: new DocBlockStore(db), artifactId: 1 };
}

const FIXTURES = [
  '# Plan\n\nAlpha\n\nBeta\n\nGamma\n',
  '# Title\n\n- one\n- two\n  - nested\n- three\n\nAfter the list\n',
  '| a | b |\n| - | - |\n| 1 | 2 |\n\n```js\nconst x = 1;\n\nconst y = 2;\n```\n\n---\n\nEnd\n',
  '1. first\n2. second\n\n> quote\n\nParagraph with **bold** and [[doc:7|Plan]]\n'
];

test('position keys sort between their neighbours, however many go in the same gap', () => {
  let low: string | null = null;
  const keys: string[] = [];
  for (let i = 0; i < 60; i++) {
    low = positionBetween(low, null);
    keys.push(low);
  }

  assert.deepEqual([...keys].sort(), keys);
  let high = keys[1];
  for (let i = 0; i < 60; i++) {
    const key = positionBetween(keys[0], high);
    assert.ok(keys[0] < key && key < high);
    high = key;
  }

  assert.throws(() => positionBetween('b', 'a'));
});

test('rendering the stored blocks gives back the Markdown they were split from', () => {
  for (const markdown of FIXTURES) {
    assert.equal(renderBlocks(splitBlocks(markdown)), markdown);
    const { store, artifactId } = setup();
    store.replaceWith(artifactId, splitBlocks(markdown), 1);
    assert.equal(store.render(artifactId), markdown);
  }
});

test('a whole text written gives every block a new ID, and marks all of them as changed', () => {
  const { store, artifactId } = setup();
  const first = store.replaceWith(artifactId, splitBlocks('# Plan\n\nAlpha\n'), 1);
  const next = store.replaceWith(artifactId, splitBlocks('# Plan\n\nAlpha\n\nNew\n'), 2);
  assert.equal(next.length, 3);
  assert.ok(next.every((block) => !first.some((old) => old.id === block.id)));
  assert.deepEqual(
    next.map((block) => block.changedIn),
    [2, 2, 2]
  );
  assert.equal(store.render(artifactId), '# Plan\n\nAlpha\n\nNew\n');
});

test('operations by ID insert, update, move and delete, and the render follows', () => {
  const { store, artifactId } = setup();
  const [first, second, third] = store.replaceWith(artifactId, splitBlocks('A\n\nB\n\nC\n'), 1);
  store.apply(
    artifactId,
    [
      { kind: 'update', id: second.id, text: 'B2' },
      { kind: 'insert', id: 'new1', after: first.id, text: 'N' },
      { kind: 'move', id: third.id, after: null },
      { kind: 'delete', id: first.id }
    ],
    { revision: 2 }
  );
  assert.equal(store.render(artifactId), 'C\n\nN\n\nB2\n');
  assert.deepEqual(
    store.list(artifactId).map((block) => block.id),
    [third.id, 'new1', second.id]
  );
});

test('a refused operation leaves the whole write unapplied', () => {
  const { store, artifactId } = setup();
  const [first, second] = store.replaceWith(artifactId, splitBlocks('A\n\nB\n'), 1);
  assert.throws(
    () =>
      store.apply(
        artifactId,
        [
          { kind: 'update', id: first.id, text: 'A2' },
          { kind: 'update', id: second.id, text: 'B2' }
        ],
        { revision: 2, isHeld: (id) => id === second.id }
      ),
    (error) => error instanceof BlockRefusal && error.reason === 'held' && error.blockId === second.id
  );
  assert.equal(store.render(artifactId), 'A\n\nB\n');
});

test('a stale operation is refused only for the block that changed since the writer read', () => {
  const { store, artifactId } = setup();
  const [first, second] = store.replaceWith(artifactId, splitBlocks('A\n\nB\n'), 1);
  store.apply(artifactId, [{ kind: 'update', id: first.id, text: 'A by user' }], { revision: 2 });
  store.apply(artifactId, [{ kind: 'update', id: second.id, text: 'B by agent' }], { revision: 3, baseRevision: 1 });
  assert.throws(
    () => store.apply(artifactId, [{ kind: 'update', id: first.id, text: 'A by agent' }], { revision: 4, baseRevision: 1 }),
    (error) => error instanceof BlockRefusal && error.reason === 'stale'
  );
  assert.equal(store.render(artifactId), 'A by user\n\nB by agent\n');
});

test('a missing block and a taken ID are refused', () => {
  const { store, artifactId } = setup();
  const [first] = store.replaceWith(artifactId, splitBlocks('A\n'), 1);
  assert.throws(() => store.apply(artifactId, [{ kind: 'delete', id: 'nope' }], { revision: 2 }), { reason: 'missing' });
  assert.throws(() => store.apply(artifactId, [{ kind: 'insert', id: first.id, after: null, text: 'x' }], { revision: 2 }), { reason: 'taken' });
});

test('a version is a copy of the block list, and restoring it brings back the same IDs', () => {
  const { db, store, artifactId } = setup();
  const [first, second] = store.replaceWith(artifactId, splitBlocks('A\n\nB\n'), 1);
  db.prepare("INSERT INTO artifact_versions (doc_id, version, title, markdown, at) VALUES (1, 1, 'Doc', 'A\n\nB\n', 1)").run();
  store.snapshot(artifactId, 1);
  store.apply(
    artifactId,
    [
      { kind: 'delete', id: first.id },
      { kind: 'insert', id: 'x', after: second.id, text: 'X' }
    ],
    { revision: 2 }
  );
  const restored = store.restore(artifactId, 1, 3);
  assert.deepEqual(
    restored.map((block) => block.id),
    [first.id, second.id]
  );
  assert.equal(store.render(artifactId), 'A\n\nB\n');
  assert.equal(store.find(artifactId, 'x'), undefined);
});

test('deleting the document deletes its blocks and their versions', () => {
  const { db, store, artifactId } = setup();
  store.replaceWith(artifactId, splitBlocks('A\n'), 1);
  db.prepare("INSERT INTO artifact_versions (doc_id, version, title, markdown, at) VALUES (1, 1, 'Doc', 'A\n', 1)").run();
  store.snapshot(artifactId, 1);
  db.prepare('DELETE FROM artifacts WHERE id = 1').run();
  assert.equal(store.list(artifactId).length, 0);
  assert.equal(store.versionBlocks(1).length, 0);
});
