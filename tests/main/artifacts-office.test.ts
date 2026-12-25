import { test } from 'node:test';
import { saveText } from './save-text';
import { editText } from './edit-text';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../src/main/migrations';
import { ArtifactStore } from '../../src/main/artifacts';
import { officeTools } from '../../contrib/office/server/tools';
import { blankOffice, textOf } from '../../contrib/office/common/engine/office';

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  for (const id of ['t1', 't2']) {
    db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES (?, 'T', 'm', 1, 1)").run(id);
  }

  return { db, store: new ArtifactStore(db) };
}

const file = (...bytes: number[]) => new Uint8Array(bytes);

test('an office file is stored byte for byte and listed with its format', () => {
  const { store } = setup();
  const artifact = store.createOffice('t1', 'Q3 deck', { format: 'pptx', bytes: file(0, 1, 2, 255), markdown: '# Q3' });
  assert.equal(artifact.kind, 'office');
  assert.equal(artifact.format, 'pptx');
  assert.deepEqual([...store.getBytes('t1', artifact.id)!], [0, 1, 2, 255]);
  assert.deepEqual(
    store.list('t1').map((document) => [document.kind, document.format, document.pending]),
    [['office', 'pptx', 0]]
  );
  assert.equal(store.get('t1', artifact.id)!.markdown, '# Q3');
  assert.ok(!('bytes' in store.get('t1', artifact.id)!), 'reading the artifact does not carry the file');
});

test('creating again with the same title and format replaces the file and keeps the old one as a version', () => {
  const { store } = setup();
  const artifact = store.createOffice('t1', 'Deck', { format: 'pptx', bytes: file(1), markdown: 'one' });
  const otherArtifact = store.createOffice('t1', 'deck', { format: 'pptx', bytes: file(2), markdown: 'two' });
  assert.equal(otherArtifact.id, artifact.id);
  assert.equal(otherArtifact.version, 2);
  assert.equal(store.list('t1').length, 1);
  const [version] = store.versions('t1', artifact.id);
  assert.deepEqual([...store.getBytes('t1', artifact.id, version.id)!], [1]);
  assert.deepEqual([...store.getBytes('t1', artifact.id)!], [2]);
  // Same title, other format: a different artifact.
  assert.notEqual(store.createOffice('t1', 'Deck', { format: 'xlsx', bytes: file(3), markdown: 'x' }).id, artifact.id);
});

test('restoring a version brings back that file and can itself be undone', () => {
  const { store } = setup();
  const artifact = store.createOffice('t1', 'Deck', { format: 'pptx', bytes: file(1), markdown: 'one' });
  store.writeOffice('t1', artifact.id, { bytes: file(2), markdown: 'two' });
  const old = store.versions('t1', artifact.id).find((version) => version.version === 1)!;
  const restored = store.restore('t1', artifact.id, old.id)!;
  assert.equal(restored.kind, 'office');
  assert.deepEqual([...store.getBytes('t1', artifact.id)!], [1]);
  assert.equal(store.get('t1', artifact.id)!.markdown, 'one');
  assert.equal(store.get('t1', artifact.id)!.version, 3);
  assert.ok(
    store.versions('t1', artifact.id).some((version) => store.getBytes('t1', artifact.id, version.id)![0] === 2),
    'the file it replaced is still there'
  );
});

test('a user save snapshots only the first edit after an agent write', () => {
  const { store } = setup();
  const artifact = store.createOffice('t1', 'Deck', { format: 'pptx', bytes: file(1), markdown: 'one' });
  store.saveBytes('t1', artifact.id, { bytes: file(2), markdown: 'two' });
  store.saveBytes('t1', artifact.id, { bytes: file(3), markdown: 'three' });
  assert.equal(store.versions('t1', artifact.id).length, 1);
  assert.deepEqual([...store.getBytes('t1', artifact.id)!], [3]);
  store.writeOffice('t1', artifact.id, { bytes: file(4), markdown: 'four' });
  store.saveBytes('t1', artifact.id, { bytes: file(5), markdown: 'five' });
  // The agent write kept the user's file (3); the next user save kept the agent's (4).
  assert.equal(store.versions('t1', artifact.id).length, 3);
});

test('only the newest 15 files are kept as versions', () => {
  const { store } = setup();
  const artifact = store.createOffice('t1', 'Deck', { format: 'pptx', bytes: file(0), markdown: 'x' });
  for (let i = 1; i <= 25; i++) {
    store.writeOffice('t1', artifact.id, { bytes: file(i), markdown: 'x' });
  }

  assert.equal(store.versions('t1', artifact.id).length, 15);
});

test('one chat cannot read or change another chat’s file', () => {
  const { store } = setup();
  const artifact = store.createOffice('t1', 'Deck', { format: 'pptx', bytes: file(1), markdown: 'one' });
  assert.equal(store.getBytes('t2', artifact.id), null);
  store.saveBytes('t2', artifact.id, { bytes: file(9), markdown: 'hijack' });
  assert.deepEqual([...store.getBytes('t1', artifact.id)!], [1]);
});

test('copying a chat copies the files and their versions', () => {
  const { store } = setup();
  const artifact = store.createOffice('t1', 'Deck', { format: 'pptx', bytes: file(1), markdown: 'one' });
  store.writeOffice('t1', artifact.id, { bytes: file(2), markdown: 'two' });
  const map = store.copyThread('t1', 't2');
  const copy = map.get(artifact.id)!;
  assert.deepEqual([...store.getBytes('t2', copy)!], [2]);
  assert.equal(store.get('t2', copy)!.format, 'pptx');
  const [version] = store.versions('t2', copy);
  assert.deepEqual([...store.getBytes('t2', copy, version.id)!], [1]);
});

test('markdown tools refuse an office file, and bad files are refused', () => {
  const { store } = setup();
  const artifact = store.createOffice('t1', 'Deck', { format: 'pptx', bytes: file(1), markdown: 'one' });
  assert.throws(() => store.edit('t1', artifact.id, { edits: [{ oldText: 'one', newText: 'two' }] }), /Office file/);
  assert.throws(() => store.write('t1', artifact.id, { markdown: 'text' }), /Office file/);
  assert.throws(() => store.create('t1', 'x', 'y', { kind: 'office' }), /createOffice/);
  store.save('t1', artifact.id, 'ignored');
  assert.equal(store.get('t1', artifact.id)!.markdown, 'one');
  assert.throws(() => store.createOffice('t1', 'Empty', { format: 'xlsx', bytes: file(), markdown: '' }), /empty/);
  assert.equal(store.getBytes('t1', store.create('t1', 'Notes', '# hi').id), null, 'a markdown doc has no file');
});

test('the user can rename and delete artifacts', async () => {
  const { store } = setup();
  const artifact = store.createOffice('t1', 'Budget', { format: 'xlsx', bytes: new Uint8Array([1, 2, 3]), markdown: 'x' });
  const otherArtifact = store.createOffice('t1', 'Plan', { format: 'xlsx', bytes: new Uint8Array([4, 5, 6]), markdown: 'y' });
  assert.equal(store.rename('t1', artifact.id, '  Budget   2027 ').title, 'Budget 2027');
  assert.throws(() => store.rename('t1', otherArtifact.id, '   '), /Give it a name/);
  assert.equal(store.rename('t1', otherArtifact.id, 'Plan').title, 'Plan'); // keeping its own name is fine
  // the agent's create-by-name now finds the renamed file
  assert.equal(store.createOffice('t1', 'budget 2027', { format: 'xlsx', bytes: new Uint8Array([7]), markdown: 'z' }).id, artifact.id);
  // names need not be unique
  assert.equal(store.rename('t1', otherArtifact.id, 'Budget 2027').title, 'Budget 2027');
  // a Markdown document is named by its first heading, so the heading is renamed with it
  const document = store.create('t1', 'Notes', '# Notes\n\nBody');
  assert.equal(store.rename('t1', document.id, 'Meeting notes').markdown, '# Meeting notes\n\nBody\n');
  assert.equal(store.get('t1', document.id)!.title, 'Meeting notes');
  // deleting takes the history and the file with it; another chat's ids are out of reach
  store.writeOffice('t1', otherArtifact.id, { bytes: new Uint8Array([9, 9]), markdown: 'w' });
  assert.throws(() => store.remove('t2', otherArtifact.id), /no artifact/);
  store.remove('t1', otherArtifact.id);
  assert.equal(store.get('t1', otherArtifact.id), null);
  assert.equal(store.getBytes('t1', otherArtifact.id), null);
  assert.deepEqual(
    store
      .list('t1')
      .map((otherArtifact) => otherArtifact.title)
      .sort(),
    ['Budget 2027', 'Meeting notes']
  );
  // an autosave that arrives after the delete is ignored rather than failing
  assert.doesNotThrow(() => store.saveBytes('t1', otherArtifact.id, { bytes: new Uint8Array([1]) }));
});

test('a document save keeps what the agent wrote meanwhile, and the agent text stays in history', () => {
  const { store } = setup();
  const artifact = store.create('t1', 'Doc', '# Doc\n\none\n\ntwo\n');
  editText(store, 't1', artifact.id, [{ oldText: 'two', newText: 'two by agent' }]);
  const saved = saveText(store, 't1', artifact.id, '# Doc\n\none typed\n\ntwo by agent\n');
  assert.equal(saved?.markdown, '# Doc\n\none typed\n\ntwo by agent\n');
  assert.equal(saved?.version, 2);
  assert.ok(store.versions('t1', artifact.id).some((version) => version.version === 2));
});

test('two Excel writes started together on one file both land', async () => {
  const { store } = setup();
  const tools = Object.fromEntries(officeTools(store).map((tool) => [tool.name, tool]));
  const write = (args: Record<string, unknown>) =>
    (tools.office_xlsx_write as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(args, {
      configurable: { thread_id: 't1', workspace: '' }
    });
  const bytes = await blankOffice('xlsx');
  const artifact = store.createOffice('t1', 'Budget', { format: 'xlsx', bytes, markdown: await textOf(bytes, 'xlsx') });
  await Promise.all([
    write({ artifact_id: artifact.id, cells: [{ cell: 'A1', value: 'first' }] }),
    write({ artifact_id: artifact.id, cells: [{ cell: 'B1', value: 'second' }] })
  ]);
  const text = store.get('t1', artifact.id)!.markdown;
  assert.match(text, /first/);
  assert.match(text, /second/);
  assert.equal(store.get('t1', artifact.id)!.version, 3);
});

test('members write Office files as themselves: two members writing one file together both land, each version names its member', async () => {
  const { store } = setup();
  const actorOf = (id: string) => (id.startsWith('m') ? (`agent:${id}` as const) : ('persona' as const));
  const tools = Object.fromEntries(officeTools(store, (id) => (id.startsWith('m') ? 't1' : id), undefined, { actorOf }).map((tool) => [tool.name, tool]));
  const write = (thread: string, args: Record<string, unknown>) =>
    (tools.office_xlsx_write as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(args, {
      configurable: { thread_id: thread, workspace: '' }
    });
  const bytes = await blankOffice('xlsx');
  const backend = store.createOffice('t1', 'Plan', { format: 'xlsx', bytes, markdown: await textOf(bytes, 'xlsx') });
  await Promise.all([
    write('m1', { artifact_id: backend.id, cells: [{ cell: 'A1', value: 'from critic' }] }),
    write('m2', { artifact_id: backend.id, cells: [{ cell: 'B1', value: 'from legal' }] })
  ]);
  const text = store.get('t1', backend.id)!.markdown;
  assert.match(text, /from critic/);
  assert.match(text, /from legal/);
  // Earlier versions are kept with their actor; the current one is the artifact's own.
  const actors = [...store.versions('t1', backend.id).map((version) => version.actor), store.get('t1', backend.id)!.actor];
  assert.ok(actors.includes('agent:m1') && actors.includes('agent:m2'), actors.join(','));
});
