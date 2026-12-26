// The agent reads a document's blocks with their IDs and changes them by ID.
import { test } from 'node:test';
import { wrapSqliteDatabase } from '../../src/main/persistence/sqlite-dialect';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../src/main/migrations';
import { ArtifactStore } from '../../src/main/artifacts';
import { CommentStore } from '../../src/main/comments';
import { artifactTools } from '../../src/main/agent/tools/artifact-tools';

const DOC = '# Plan\n\nAlpha\n\nBeta\n\nGamma\n';

async function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const store = new ArtifactStore(wrapSqliteDatabase(db));
  const tools = Object.fromEntries(artifactTools(store, new CommentStore(wrapSqliteDatabase(db))).map((tool) => [tool.name, tool]));
  const call = async (name: string, args: Record<string, unknown>) =>
    String(
      await (tools[name] as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(args, { configurable: { thread_id: 't1' } })
    );
  const doc = (await store.create('t1', 'Plan', DOC));

  return { store, call, doc };
}

test('reading a document always shows the revision and each block under its ID', async () => {
  const { store, call, doc } = await setup();
  const text = await call('artifact_read', { artifact_id: doc.id });
  assert.match(text, /revision 1/);
  for (const block of (await store.listBlocks('t1', doc.id))) {
    assert.ok(text.includes(`[${block.id}] ${block.text}`));
  }
});

test('artifact_block changes the blocks it names and leaves the others, even ones the user edited since', async () => {
  const { store, call, doc } = await setup();
  const [, alpha, beta] = (await store.listBlocks('t1', doc.id));
  (await store.saveBlocks('t1', doc.id, [{ kind: 'update', id: alpha.id, text: 'Alpha, by the user' }]));
  const result = await call('artifact_block', {
    artifact_id: doc.id,
    base_revision: 1,
    operations: [
      { op: 'update', block_id: beta.id, markdown: 'Beta changed' },
      { op: 'insert', after: beta.id, markdown: 'One\n\nTwo' }
    ]
  });
  assert.match(result, /Changed 2 blocks of artifact #\d+ \(version 2, revision 3\)/);
  assert.equal((await store.get('t1', doc.id))!.markdown, '# Plan\n\nAlpha, by the user\n\nBeta changed\n\nOne\n\nTwo\n\nGamma\n');
});

test('a block the user changed after base_revision is refused and nothing is written', async () => {
  const { store, call, doc } = await setup();
  const [, alpha, beta] = (await store.listBlocks('t1', doc.id));
  (await store.saveBlocks('t1', doc.id, [{ kind: 'update', id: beta.id, text: 'Beta, by the user' }]));
  const before = (await store.get('t1', doc.id))!;
  const result = await call('artifact_block', {
    artifact_id: doc.id,
    base_revision: 1,
    operations: [
      { op: 'update', block_id: alpha.id, markdown: 'Alpha changed' },
      { op: 'delete', block_id: beta.id }
    ]
  });
  assert.doesNotMatch(result, /^Changed/);
  assert.equal((await store.get('t1', doc.id))!.markdown, before.markdown);
});

test('move and delete work by ID, and an update of several blocks of text adds the rest below', async () => {
  const { store, call, doc } = await setup();
  const [title, alpha, beta, gamma] = (await store.listBlocks('t1', doc.id));
  await call('artifact_block', {
    artifact_id: doc.id,
    base_revision: 1,
    operations: [
      { op: 'move', block_id: gamma.id, after: title.id },
      { op: 'delete', block_id: beta.id },
      { op: 'update', block_id: alpha.id, markdown: 'Alpha\n\nAlpha two' }
    ]
  });
  assert.equal((await store.get('t1', doc.id))!.markdown, '# Plan\n\nGamma\n\nAlpha\n\nAlpha two\n');
});

test('artifact_section fills only the pending marker block, so what the user wrote elsewhere stays', async () => {
  const { store, call } = await setup();
  const brief = (await store.create('t1', 'Brief', '# Brief\n\n## Pricing\n\n[[pending: prices]]\n\n## Risks\n\n[[pending: risks]]\n'));
  const [, , , , risksBody] = (await store.listBlocks('t1', brief.id));
  (await store.saveBlocks('t1', brief.id, [{ kind: 'update', id: risksBody.id, text: 'Churn, by the user.' }]));
  const done = await call('artifact_section', { artifact_id: brief.id, heading: 'Pricing', markdown: 'Ten a seat.\n\nBilled yearly.' });
  assert.match(done, /^Wrote "Pricing"/);
  assert.equal((await store.get('t1', brief.id))!.markdown, '# Brief\n\n## Pricing\n\nTen a seat.\n\nBilled yearly.\n\n## Risks\n\nChurn, by the user.\n');
  assert.match(await call('artifact_section', { artifact_id: brief.id, heading: 'Risks', markdown: 'Overwritten.' }), /already has content/);
});

test('the first block is the name of the document: it cannot be deleted or moved, and nothing goes above it', async () => {
  const { store, call, doc } = await setup();
  const [title, alpha] = (await store.listBlocks('t1', doc.id));
  const before = (await store.get('t1', doc.id))!.markdown;
  for (const operation of [
    { op: 'delete', block_id: title.id },
    { op: 'move', block_id: title.id, after: alpha.id },
    { op: 'move', block_id: alpha.id, after: null },
    { op: 'insert', after: null, markdown: 'Above' }
  ]) {
    assert.doesNotMatch(await call('artifact_block', { artifact_id: doc.id, base_revision: 1, operations: [operation] }), /^Changed/);
  }

  assert.equal((await store.get('t1', doc.id))!.markdown, before);
  assert.match(
    await call('artifact_block', { artifact_id: doc.id, base_revision: 1, operations: [{ op: 'update', block_id: title.id, markdown: '# Plan B' }] }),
    /renamed the document/
  );
});

test('replace changes words inside one block, and several in one call apply in order', async () => {
  const { store, call, doc } = await setup();
  const [, alpha, beta] = (await store.listBlocks('t1', doc.id));
  const result = await call('artifact_block', {
    artifact_id: doc.id,
    base_revision: 1,
    operations: [
      { op: 'replace', block_id: alpha.id, old_text: 'Alp', new_text: 'Sal' },
      { op: 'replace', block_id: alpha.id, old_text: 'Salha', new_text: 'Salad' },
      { op: 'replace', block_id: beta.id, old_text: 'Beta', new_text: 'Bet' }
    ]
  });
  assert.match(result, /^Changed 3 blocks/);
  assert.equal((await store.get('t1', doc.id))!.markdown, '# Plan\n\nSalad\n\nBet\n\nGamma\n');
});

test('replace refuses words that are not in the block, or are in it more than once, and writes nothing', async () => {
  const { store, call, doc } = await setup();
  (await store.applyBlocks('t1', doc.id, [{ kind: 'update', id: (await store.listBlocks('t1', doc.id))[1].id, text: 'one two one' }]));
  const [, alpha, beta] = (await store.listBlocks('t1', doc.id));
  const replace = async (blockId: string, oldText: string) =>
    call('artifact_block', {
      artifact_id: doc.id,
      base_revision: (await store.get('t1', doc.id))!.revision,
      operations: [
        { op: 'replace', block_id: beta.id, old_text: 'Beta', new_text: 'Changed' },
        { op: 'replace', block_id: blockId, old_text: oldText, new_text: 'x' }
      ]
    });
  assert.match(await replace(alpha.id, 'one'), /is in block .* 2 times/);
  assert.match(await replace(alpha.id, 'three'), /was not found in block/);
  assert.match(await replace('nope', 'one'), /There is no block nope/);
  assert.doesNotMatch((await store.get('t1', doc.id))!.markdown, /Changed/);
});

test('artifact_edit no longer changes a document', async () => {
  const { call, doc } = await setup();
  assert.match(
    await call('artifact_edit', { artifact_id: doc.id, edits: [{ old_text: 'Alpha', new_text: 'A' }] }),
    /is a document: change it with artifact_block/
  );
});
