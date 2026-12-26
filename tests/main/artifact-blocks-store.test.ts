// A document's blocks are stored beside its text: their IDs hold across writes, and an agent can change one block by ID.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ArtifactStore } from '../../src/main/artifacts';
import { DocBlockStore } from '../../src/main/doc-blocks';
import { openStores } from '../support/stores';
import { saveText } from './save-text';
import { editText } from './edit-text';

const DOC = '# Plan\n\nAlpha\n\nBeta\n\nGamma\n';

async function setup() {
  const { db, threads } = openStores();
  const store = new ArtifactStore(db);
  const blocks = new DocBlockStore(db);
  const chat = (await threads.create(null, 'm', { title: 'Chat' })).id;
  const { id } = store.create(chat, 'Plan', DOC);
  const ids = () => blocks.list(id).map((block) => block.id);

  return { store, blocks, chat, id, ids };
}

test('a new document has blocks, and an edit or a save that keeps a block keeps its ID', async () => {
  const { store, chat, id, ids } = await setup();
  const before = ids();
  assert.equal(before.length, 4);
  editText(store, chat, id, [{ oldText: 'Beta', newText: 'Beta changed' }]);
  assert.deepEqual(ids(), before);
  saveText(store, chat, id, '# Plan\n\nAlpha\n\nBeta changed again\n\nGamma\n\nDelta\n');
  assert.deepEqual(ids().slice(0, 4), before);
  assert.equal(ids().length, 5);
});

test('an agent changes one block by ID as one new version, and the text follows', async () => {
  const { store, blocks, chat, id, ids } = await setup();
  const [, alpha, beta] = ids();
  const written = store.applyBlocks(chat, id, [
    { kind: 'update', id: beta, text: 'Beta by block' },
    { kind: 'insert', id: 'extra', after: alpha, text: 'Inserted' }
  ]);
  assert.equal(written.version, 2);
  assert.equal(written.markdown, '# Plan\n\nAlpha\n\nInserted\n\nBeta by block\n\nGamma\n');
  assert.equal(blocks.render(id), written.markdown);
  assert.equal(store.versions(chat, id).length, 1);
});

test('a block that changed since the agent read it is refused; the others are not', async () => {
  const { store, chat, id, ids } = await setup();
  const [, alpha, beta] = ids();
  editText(store, chat, id, [{ oldText: 'Alpha', newText: 'Alpha two' }]); // version 2 changes Alpha only
  store.applyBlocks(chat, id, [{ kind: 'update', id: beta, text: 'Beta from an old read' }], { baseRevision: 1 });
  assert.throws(
    () => store.applyBlocks(chat, id, [{ kind: 'update', id: alpha, text: 'Alpha from an old read' }], { baseRevision: 1 }),
    /changed in revision 2/
  );
  assert.match(store.get(chat, id)!.markdown, /Alpha two/);
});

test('the block the user is typing in refuses an agent operation and nothing is written', async () => {
  const { store, chat, id, ids } = await setup();
  const [, alpha, beta] = ids();
  store.holdCursor(chat, id, { key: beta });
  assert.throws(
    () =>
      store.applyBlocks(chat, id, [
        { kind: 'update', id: alpha, text: 'Alpha ok' },
        { kind: 'update', id: beta, text: 'Beta no' }
      ]),
    /user is editing/
  );
  assert.equal(store.get(chat, id)!.markdown, DOC);
  assert.equal(store.get(chat, id)!.version, 1);
});

test('restoring a version brings back the block IDs it had', async () => {
  const { store, chat, id, ids } = await setup();
  const original = ids();
  store.applyBlocks(chat, id, [{ kind: 'delete', id: original[1] }]);
  assert.equal(ids().length, 3);
  const [first] = store.versions(chat, id);
  const restored = store.restore(chat, id, first.id);
  assert.equal(restored?.markdown, DOC);
  assert.deepEqual(ids(), original);
  assert.deepEqual(
    restored?.blocks?.map((block) => block.id),
    original
  ); // what the restore returns names the restored blocks, for the editor to adopt
});

test('a copied chat has the document with block IDs of its own', async () => {
  const { store, blocks, chat, id, ids } = await setup();
  store.applyBlocks(chat, id, [{ kind: 'update', id: ids()[2], text: 'Beta 2' }]);
  const moved = store.copyThread(chat, chat);
  const copyId = moved.get(id)!;
  const copy = blocks.list(copyId);
  assert.equal(blocks.render(copyId), blocks.render(id));
  assert.equal(copy.length, ids().length);
  assert.equal(copy.filter((block) => ids().includes(block.id)).length, 0);
});

test('a block the user edited since the agent read it is refused, though the version did not move', async () => {
  const { store, chat, id, ids } = await setup();
  const [, alpha, beta] = ids();
  const read = store.get(chat, id)!;
  saveText(store, chat, id, DOC.replace('Alpha', 'Alpha by user')); // a user save: the revision goes up, the version does not
  const after = store.get(chat, id)!;
  assert.equal(after.version, read.version);
  assert.equal(after.revision, read.revision + 1);
  assert.throws(
    () => store.applyBlocks(chat, id, [{ kind: 'update', id: alpha, text: 'Alpha by agent' }], { baseRevision: read.revision }),
    /changed in revision 2/
  );
  store.applyBlocks(chat, id, [{ kind: 'update', id: beta, text: 'Beta by agent' }], { baseRevision: read.revision });
  assert.match(store.get(chat, id)!.markdown, /Alpha by user[\s\S]*Beta by agent/);
});

test('every change to a document raises its revision: agent writes, saves, renames and block writes', async () => {
  const { store, chat, id, ids } = await setup();
  const revisions = [store.get(chat, id)!.revision];
  editText(store, chat, id, [{ oldText: 'Alpha', newText: 'A2' }]);
  revisions.push(store.get(chat, id)!.revision);
  saveText(store, chat, id, DOC.replace('Alpha', 'A3'));
  revisions.push(store.get(chat, id)!.revision);
  store.rename(chat, id, 'Renamed');
  revisions.push(store.get(chat, id)!.revision);
  store.applyBlocks(chat, id, [{ kind: 'update', id: ids()[2], text: 'B2' }]);
  revisions.push(store.get(chat, id)!.revision);
  assert.deepEqual(revisions, [1, 2, 3, 4, 5]);
});

test('a read of a document names its blocks, one ID for each block of its text', async () => {
  const { store, chat, id, ids } = await setup();
  const read = store.get(chat, id)!;
  assert.deepEqual(
    read.blocks?.map((block) => block.id),
    ids()
  );
  assert.equal(read.blocks!.length, 4);
});

test('the user saves block operations: never refused, one snapshot, and a revision that goes up', async () => {
  const { store, blocks, chat, id, ids } = await setup();
  const [, alpha, beta] = ids();
  store.holdCursor(chat, id, { key: beta });
  const saved = store.saveBlocks(chat, id, [
    { kind: 'update', id: beta, text: 'Beta typed' },
    { kind: 'insert', id: 'from-editor', after: alpha, text: 'New' }
  ])!;
  assert.equal(saved.markdown, '# Plan\n\nAlpha\n\nNew\n\nBeta typed\n\nGamma\n');
  assert.equal(saved.version, 1);
  assert.equal(saved.revision, 2);
  assert.equal(saved.actor, 'user');
  assert.deepEqual(
    saved.blocks?.map((block) => block.id),
    blocks.list(id).map((block) => block.id)
  );
  store.saveBlocks(chat, id, [{ kind: 'update', id: beta, text: 'Beta typed more' }]);
  assert.equal(store.versions(chat, id).length, 1); // only the first edit after an agent write snapshots
});

test('a user save naming a block an agent removed brings it back, and one naming a gone block to delete is skipped', async () => {
  const { store, chat, id, ids } = await setup();
  const [, alpha, beta] = ids();
  store.applyBlocks(chat, id, [{ kind: 'delete', id: beta }]);
  const saved = store.saveBlocks(chat, id, [
    { kind: 'update', id: beta, text: 'Beta typed' },
    { kind: 'delete', id: 'never-there' },
    { kind: 'insert', id: 'x', after: 'also-gone', text: 'Tail' }
  ])!;
  assert.match(saved.markdown, /Beta typed/);
  assert.ok(saved.markdown.endsWith('Tail\n'));
  assert.match(saved.markdown, /Alpha/);
  assert.ok(saved.blocks!.some((block) => block.id === alpha));
});

test('saving no operations changes nothing', async () => {
  const { store, chat, id } = await setup();
  const before = store.get(chat, id)!;
  assert.equal(store.saveBlocks(chat, id, [])!.revision, before.revision);
});

test('a whole text written gives every block a new ID', async () => {
  const { store, chat, id, ids } = await setup();
  const before = ids();
  const written = store.write(chat, id, { markdown: DOC.replace('Alpha', 'A2') });
  assert.equal(written.markdown, DOC.replace('Alpha', 'A2'));
  assert.equal(ids().length, before.length);
  assert.equal(ids().filter((blockId) => before.includes(blockId)).length, 0);
});

test('renaming changes the first block, or adds one', async () => {
  const { store, chat, id, ids } = await setup();
  const first = ids()[0];
  store.rename(chat, id, 'Roadmap');
  assert.equal(ids()[0], first);
  assert.equal(store.get(chat, id)!.markdown, DOC.replace('# Plan', '# Roadmap'));
});
