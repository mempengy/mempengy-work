import { test } from 'node:test';
import { wrapSqliteDatabase } from '../../src/main/persistence/sqlite-dialect';
import { saveText } from './save-text';
import { editText } from './edit-text';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../src/main/migrations';
import { ArtifactStore, headingOf } from '../../src/main/artifacts';
import { refuseAmbiguous, renameNote } from '../../src/main/agent/tools/artifact-session';

async function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();

  return new ArtifactStore(wrapSqliteDatabase(db));
}

const THREE = '# Plan\n\nAlpha\n\nBeta\n\nGamma\n';

test('a whole text written from an older version is refused, and the agent is pointed to edits that keep what others wrote', async () => {
  const store = await setup();
  const doc = (await store.create('t1', 'Plan', THREE));
  (await editText(store, 't1', doc.id, [{ oldText: 'Beta', newText: 'Beta two' }]));
  await assert.rejects(() => store.write('t1', doc.id, { markdown: '# Plan\n\nGamma three\n', baseVersion: 1 }), /changed since you read it/);
  assert.equal((await store.get('t1', doc.id))!.markdown, '# Plan\n\nAlpha\n\nBeta two\n\nGamma\n');
});

test('a whole text written after the user edited is refused, though the version did not move', async () => {
  const store = await setup();
  const doc = (await store.create('t1', 'Plan', THREE));
  (await saveText(store, 't1', doc.id, '# Plan\n\nAlpha by user\n\nBeta\n\nGamma\n'));
  await assert.rejects(() => store.write('t1', doc.id, { markdown: '# Plan\n\nAlpha agent\n', baseVersion: 1 }), /user's edits/);
  assert.equal((await store.get('t1', doc.id))!.markdown, '# Plan\n\nAlpha by user\n\nBeta\n\nGamma\n');
});

test('an edit made after the user edited keeps the user edit', async () => {
  const store = await setup();
  const doc = (await store.create('t1', 'Plan', THREE));
  (await saveText(store, 't1', doc.id, '# Plan\n\nAlpha by user\n\nBeta\n\nGamma\n'));
  const next = (await editText(store, 't1', doc.id, [{ oldText: 'Gamma', newText: 'Gamma agent' }]));
  assert.equal(next.markdown, '# Plan\n\nAlpha by user\n\nBeta\n\nGamma agent\n');
});

test('a flow written from an old version is refused, and the message says to read again', async () => {
  const store = await setup();
  const flow = (await store.create('t1', 'Flow', '{"nodes":[]}', { kind: 'flow' }));
  (await store.write('t1', flow.id, { markdown: '{"nodes":[1]}', kind: 'flow' }));
  await assert.rejects(() => store.write('t1', flow.id, { markdown: '{"nodes":[2]}', kind: 'flow', baseVersion: 1 }), /changed since you read it/);
  assert.equal((await store.get('t1', flow.id))!.markdown, '{"nodes":[1]}');
});

test('a write based on the current version with no user edits replaces the text exactly', async () => {
  const store = await setup();
  const doc = (await store.create('t1', 'Plan', THREE));
  const next = (await store.write('t1', doc.id, { markdown: '# Plan\n\nReplaced\n', baseVersion: 1 }));
  assert.equal(next.markdown, '# Plan\n\nReplaced\n');
});

test('a base version that does not exist yet is refused', async () => {
  const store = await setup();
  const doc = (await store.create('t1', 'Plan', THREE));
  await assert.rejects(() => store.write('t1', doc.id, { markdown: '# Plan\n', baseVersion: 5 }), /does not exist; it is at version 1/);
});

test('the version row made by a write has the actor of the text it replaced', async () => {
  const store = await setup();
  const doc = (await store.create('t1', 'Plan', THREE, { kind: 'doc', actor: 'agent:m1' }));
  (await store.write('t1', doc.id, { markdown: '# Plan\n', actor: 'persona' }));
  assert.equal((await store.versions('t1', doc.id))[0].actor, 'agent:m1');
});

test("the user's save of a flow based on an older text is not written, and returns what is stored", async () => {
  const store = await setup();
  const flow = (await store.create('t1', 'Flow', '{"nodes":[]}', { kind: 'flow' }));
  (await store.write('t1', flow.id, { markdown: '{"nodes":[1]}', kind: 'flow' }));
  assert.equal((await store.save('t1', flow.id, '{"nodes":[2]}', '{"nodes":[]}'))!.markdown, '{"nodes":[1]}');
  assert.equal((await store.get('t1', flow.id))!.markdown, '{"nodes":[1]}');
  assert.equal((await store.save('t1', flow.id, '{"nodes":[2]}', '{"nodes":[1]}'))!.markdown, '{"nodes":[2]}');
});

test('an emptied title does not take the next line as the name of the document', async () => {
  assert.equal(headingOf('# \n\nFirst paragraph'), undefined);
  assert.equal(headingOf('#\n\nFirst paragraph'), undefined);
  assert.equal(headingOf('# Plan #\n\nFirst paragraph'), 'Plan');
});

test('a line break in a title does not reach the name of the document', async () => {
  assert.equal(headingOf('# Plan<br>for spring\n\nBody'), 'Plan for spring');
  assert.equal(headingOf('# <br>\n\nBody'), undefined);
});

test('the name of a document is the text of its title, without the escapes Markdown adds', async () => {
  assert.equal(headingOf('# ASS Wipe \\<br>cdd\n\nBody'), 'ASS Wipe <br>cdd');
  assert.equal(headingOf('# 2 \\* 3 \\_ \\[draft]\n\nBody'), '2 * 3 _ [draft]');
});

test('a document whose title the user removes is untitled', async () => {
  for (const edited of ['Alpha\n', '# \n\nAlpha\n']) {
    const store = await setup();
    const doc = (await store.create('t1', 'Plan', THREE));
    assert.equal((await saveText(store, 't1', doc.id, edited))?.title, 'Untitled');
  }
});

test('editing a document that never had a title heading keeps its name', async () => {
  const store = await setup();
  const doc = (await store.create('t1', 'Notes', 'Alpha\n'));
  assert.equal((await saveText(store, 't1', doc.id, 'Beta\n'))?.title, 'Notes');
});

test('a # or a formatting mark in a title is handled as Markdown means it', async () => {
  assert.equal(headingOf('# C#'), 'C#');
  assert.equal(headingOf('# Issue \\#'), 'Issue #');
  assert.equal(headingOf('# **Bold** *plan* ~~old~~ `code` [site](https://example.com)'), 'Bold plan old code site');
  assert.equal(headingOf('# snake_case_name, 2 * 3 * 4'), 'snake_case_name, 2 * 3 * 4');
});

test('renaming a document replaces a title that ends in #', async () => {
  const store = await setup();
  const doc = (await store.create('t1', 'C#', '# C#\n\nBody\n'));
  assert.equal((await store.rename('t1', doc.id, 'Go')).markdown, '# Go\n\nBody\n');
  const untitled = (await store.create('t1', 'Notes', '#\n\n# Section\n'));
  assert.equal((await store.rename('t1', untitled.id, 'Ideas')).markdown, '# Ideas\n\n# Section\n', 'the title is named, not a heading in the body');
});

test('an agent write names a document by its first line only', async () => {
  const store = await setup();
  const doc = (await store.create('t1', 'Heklko', '# Heklko\n\nBody'));
  assert.equal((await editText(store, 't1', doc.id, [{ oldText: '# Heklko', newText: '# Hello' }])).title, 'Hello');
  assert.equal((await store.write('t1', doc.id, { markdown: 'Body\n\n# Section' })).title, 'Hello', 'a heading further down does not name it');
});

test('a rename by editing is reported, and a shared name is not created over', async () => {
  assert.match(renameNote('Heklko', 'Hello'), /renamed the document from "Heklko" to "Hello"/);
  assert.equal(renameNote('Hello', 'Hello'), '');
  assert.equal(renameNote(undefined, 'Hello'), '');
  assert.doesNotThrow(() => refuseAmbiguous([{ id: 1, title: 'Hello' }], 'artifact_edit'));
  assert.throws(
    () =>
      refuseAmbiguous(
        [
          { id: 1, title: 'Hello' },
          { id: 2, title: 'Hello' }
        ],
        'artifact_edit'
      ),
    /#1, #2.*ask them/
  );
});
