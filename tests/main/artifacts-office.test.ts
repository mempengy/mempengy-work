import { test } from 'node:test';
import { wrapTestDb } from '../support/db-fixture';
import { saveText } from './save-text';
import { editText } from './edit-text';
import assert from 'node:assert/strict';
import { createTestDb } from '../support/db-fixture';
import { migrateDatabase } from '../support/db-fixture';
import { officeTools } from '@mempengy/features/office/server/tools';
import { blankOffice, textOf } from '@mempengy/shared/features/office/common/engine/office';
import { createDatabaseData } from '@mempengy/core/data/database';
import { artifactsOn } from '../support/stores';

async function setup() {
  const db = createTestDb();
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  for (const id of ['t1', 't2']) {
    db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES (?, 'T', 'm', 1, 1)").run(id);
  }

  const appDb = wrapTestDb(db);

  return { db, appDb, store: artifactsOn(appDb) };
}

const file = (...bytes: number[]) => new Uint8Array(bytes);

test('an office file is stored byte for byte and listed with its format', async () => {
  const { store } = await setup();
  const artifact = await store.createFile('t1', 'Q3 deck', { format: 'pptx', bytes: file(0, 1, 2, 255), markdown: '# Q3' });
  assert.equal(artifact.kind, 'file');
  assert.equal(artifact.format, 'pptx');
  assert.deepEqual([...(await store.getBytes('t1', artifact.id))!], [0, 1, 2, 255]);
  assert.deepEqual(
    (await store.list('t1')).map((document) => [document.kind, document.format, document.pending]),
    [['file', 'pptx', 0]]
  );
  assert.equal((await store.get('t1', artifact.id))!.markdown, '# Q3');
  assert.ok(!('bytes' in (await store.get('t1', artifact.id))!), 'reading the artifact does not carry the file');
});

test('creating again with the same title and format replaces the file and keeps the old one as a version', async () => {
  const { store } = await setup();
  const artifact = await store.createFile('t1', 'Deck', { format: 'pptx', bytes: file(1), markdown: 'one' });
  const otherArtifact = await store.createFile('t1', 'deck', { format: 'pptx', bytes: file(2), markdown: 'two' });
  assert.equal(otherArtifact.id, artifact.id);
  assert.equal(otherArtifact.version, 2);
  assert.equal((await store.list('t1')).length, 1);
  const [version] = await store.versions('t1', artifact.id);
  assert.deepEqual([...(await store.getBytes('t1', artifact.id, version.id))!], [1]);
  assert.deepEqual([...(await store.getBytes('t1', artifact.id))!], [2]);
  // Same title, other format: a different artifact.
  assert.notEqual((await store.createFile('t1', 'Deck', { format: 'xlsx', bytes: file(3), markdown: 'x' })).id, artifact.id);
});

test('restoring a version brings back that file and can itself be undone', async () => {
  const { store } = await setup();
  const artifact = await store.createFile('t1', 'Deck', { format: 'pptx', bytes: file(1), markdown: 'one' });
  await store.writeOffice('t1', artifact.id, { bytes: file(2), markdown: 'two' });
  const old = (await store.versions('t1', artifact.id)).find((version) => version.version === 1)!;
  const restored = (await store.restore('t1', artifact.id, old.id))!;
  assert.equal(restored.kind, 'file');
  assert.deepEqual([...(await store.getBytes('t1', artifact.id))!], [1]);
  assert.equal((await store.get('t1', artifact.id))!.markdown, 'one');
  assert.equal((await store.get('t1', artifact.id))!.version, 3);
  assert.ok(
    (await Promise.all((await store.versions('t1', artifact.id)).map(async (version) => (await store.getBytes('t1', artifact.id, version.id))![0] === 2))).some(
      Boolean
    ),
    'the file it replaced is still there'
  );
});

test('a user save snapshots only the first edit after an agent write', async () => {
  const { store } = await setup();
  const artifact = await store.createFile('t1', 'Deck', { format: 'pptx', bytes: file(1), markdown: 'one' });
  await store.saveBytes('t1', artifact.id, { bytes: file(2), markdown: 'two' });
  await store.saveBytes('t1', artifact.id, { bytes: file(3), markdown: 'three' });
  assert.equal((await store.versions('t1', artifact.id)).length, 1);
  assert.deepEqual([...(await store.getBytes('t1', artifact.id))!], [3]);
  await store.writeOffice('t1', artifact.id, { bytes: file(4), markdown: 'four' });
  await store.saveBytes('t1', artifact.id, { bytes: file(5), markdown: 'five' });
  // The agent write kept the user's file (3); the next user save kept the agent's (4).
  assert.equal((await store.versions('t1', artifact.id)).length, 3);
});

test('only the newest 15 files are kept as versions', async () => {
  const { store } = await setup();
  const artifact = await store.createFile('t1', 'Deck', { format: 'pptx', bytes: file(0), markdown: 'x' });
  for (let i = 1; i <= 25; i++) {
    await store.writeOffice('t1', artifact.id, { bytes: file(i), markdown: 'x' });
  }

  assert.equal((await store.versions('t1', artifact.id)).length, 15);
});

test('one chat cannot read or change another chat’s file', async () => {
  const { store } = await setup();
  const artifact = await store.createFile('t1', 'Deck', { format: 'pptx', bytes: file(1), markdown: 'one' });
  assert.equal(await store.getBytes('t2', artifact.id), null);
  await store.saveBytes('t2', artifact.id, { bytes: file(9), markdown: 'hijack' });
  assert.deepEqual([...(await store.getBytes('t1', artifact.id))!], [1]);
});

test('copying a chat copies the files and their versions', async () => {
  const { store, appDb } = await setup();
  const artifact = await store.createFile('t1', 'Deck', { format: 'pptx', bytes: file(1), markdown: 'one' });
  await store.writeOffice('t1', artifact.id, { bytes: file(2), markdown: 'two' });
  const { threads } = createDatabaseData(appDb);
  const { chat, documents } = await threads.fork('t1', { title: 'Copy', titleSource: 'user', parentId: null, hasDocuments: true });
  const copy = new Map(documents).get(artifact.id)!;
  assert.deepEqual([...(await store.getBytes(chat.id, copy))!], [2]);
  assert.equal((await store.get(chat.id, copy))!.format, 'pptx');
  const [version] = await store.versions(chat.id, copy);
  assert.deepEqual([...(await store.getBytes(chat.id, copy, version.id))!], [1]);
});

test('markdown tools refuse an office file, and bad files are refused', async () => {
  const { store } = await setup();
  const artifact = await store.createFile('t1', 'Deck', { format: 'pptx', bytes: file(1), markdown: 'one' });
  await assert.rejects(() => store.edit('t1', artifact.id, { edits: [{ oldText: 'one', newText: 'two' }] }), /Office file/);
  await assert.rejects(() => store.write('t1', artifact.id, { markdown: 'text' }), /Office file/);
  await assert.rejects(() => store.create('t1', 'x', 'y', { kind: 'file' }), /createFile/);
  await store.save('t1', artifact.id, 'ignored');
  assert.equal((await store.get('t1', artifact.id))!.markdown, 'one');
  await assert.rejects(async () => await store.createFile('t1', 'Empty', { format: 'xlsx', bytes: file(), markdown: '' }), /empty/);
  assert.equal(await store.getBytes('t1', (await store.create('t1', 'Notes', '# hi')).id), null, 'a markdown doc has no file');
});

test('the user can rename and delete artifacts', async () => {
  const { store } = await setup();
  const artifact = await store.createFile('t1', 'Budget', { format: 'xlsx', bytes: new Uint8Array([1, 2, 3]), markdown: 'x' });
  const otherArtifact = await store.createFile('t1', 'Plan', { format: 'xlsx', bytes: new Uint8Array([4, 5, 6]), markdown: 'y' });
  assert.equal((await store.rename('t1', artifact.id, '  Budget   2027 ')).title, 'Budget 2027');
  await assert.rejects(() => store.rename('t1', otherArtifact.id, '   '), /Give it a name/);
  assert.equal((await store.rename('t1', otherArtifact.id, 'Plan')).title, 'Plan'); // keeping its own name is fine
  // the agent's create-by-name now finds the renamed file
  assert.equal((await store.createFile('t1', 'budget 2027', { format: 'xlsx', bytes: new Uint8Array([7]), markdown: 'z' })).id, artifact.id);
  // names need not be unique
  assert.equal((await store.rename('t1', otherArtifact.id, 'Budget 2027')).title, 'Budget 2027');
  // a Markdown document is named by its first heading, so the heading is renamed with it
  const document = await store.create('t1', 'Notes', '# Notes\n\nBody');
  assert.equal((await store.rename('t1', document.id, 'Meeting notes')).markdown, '# Meeting notes\n\nBody\n');
  assert.equal((await store.get('t1', document.id))!.title, 'Meeting notes');
  // deleting takes the history and the file with it; another chat's ids are out of reach
  await store.writeOffice('t1', otherArtifact.id, { bytes: new Uint8Array([9, 9]), markdown: 'w' });
  await assert.rejects(() => store.remove('t2', otherArtifact.id), /no artifact/);
  await store.remove('t1', otherArtifact.id);
  assert.equal(await store.get('t1', otherArtifact.id), null);
  assert.equal(await store.getBytes('t1', otherArtifact.id), null);
  assert.deepEqual((await store.list('t1')).map((otherArtifact) => otherArtifact.title).sort(), ['Budget 2027', 'Meeting notes']);
  // an autosave that arrives after the delete is ignored rather than failing
  await assert.doesNotReject(async () => store.saveBytes('t1', otherArtifact.id, { bytes: new Uint8Array([1]) }));
});

test('a document save keeps what the agent wrote meanwhile, and the agent text stays in history', async () => {
  const { store } = await setup();
  const artifact = await store.create('t1', 'Doc', '# Doc\n\none\n\ntwo\n');
  await editText(store, 't1', artifact.id, [{ oldText: 'two', newText: 'two by agent' }]);
  const saved = await saveText(store, 't1', artifact.id, '# Doc\n\none typed\n\ntwo by agent\n');
  assert.equal(saved?.markdown, '# Doc\n\none typed\n\ntwo by agent\n');
  assert.equal(saved?.version, 2);
  assert.ok((await store.versions('t1', artifact.id)).some((version) => version.version === 2));
});

test('two Excel writes started together on one file both land', async () => {
  const { store } = await setup();
  const tools = Object.fromEntries(officeTools(store).map((tool) => [tool.name, tool]));
  const write = (args: Record<string, unknown>) =>
    (tools.office_xlsx_write as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(args, {
      configurable: { thread_id: 't1', workspace: '' }
    });
  const bytes = await blankOffice('xlsx');
  const artifact = await store.createFile('t1', 'Budget', { format: 'xlsx', bytes, markdown: await textOf(bytes, 'xlsx') });
  await Promise.all([
    write({ artifact_id: artifact.id, cells: [{ cell: 'A1', value: 'first' }] }),
    write({ artifact_id: artifact.id, cells: [{ cell: 'B1', value: 'second' }] })
  ]);
  const text = (await store.get('t1', artifact.id))!.markdown;
  assert.match(text, /first/);
  assert.match(text, /second/);
  assert.equal((await store.get('t1', artifact.id))!.version, 3);
});

test('members write Office files as themselves: two members writing one file together both land, each version names its member', async () => {
  const { store } = await setup();
  const actorOf = (id: string) => (id.startsWith('m') ? (`agent:${id}` as const) : ('persona' as const));
  const tools = Object.fromEntries(officeTools(store, (id) => (id.startsWith('m') ? 't1' : id), undefined, { actorOf }).map((tool) => [tool.name, tool]));
  const write = (thread: string, args: Record<string, unknown>) =>
    (tools.office_xlsx_write as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(args, {
      configurable: { thread_id: thread, workspace: '' }
    });
  const bytes = await blankOffice('xlsx');
  const backend = await store.createFile('t1', 'Plan', { format: 'xlsx', bytes, markdown: await textOf(bytes, 'xlsx') });
  await Promise.all([
    write('m1', { artifact_id: backend.id, cells: [{ cell: 'A1', value: 'from critic' }] }),
    write('m2', { artifact_id: backend.id, cells: [{ cell: 'B1', value: 'from legal' }] })
  ]);
  const text = (await store.get('t1', backend.id))!.markdown;
  assert.match(text, /from critic/);
  assert.match(text, /from legal/);
  // Earlier versions are kept with their actor; the current one is the artifact's own.
  const actors = [...(await store.versions('t1', backend.id)).map((version) => version.actor), (await store.get('t1', backend.id))!.actor];
  assert.ok(actors.includes('agent:m1') && actors.includes('agent:m2'), actors.join(','));
});
