// Locks name blocks by the IDs the store gives them, so an exact change by block operations is judged exactly, not by a guess.
import { DatabaseClaims } from '@mempengy/core/data/database/claims';
import { test } from 'node:test';
import { wrapTestDb } from '../support/db-fixture';
import assert from 'node:assert/strict';
import { createTestDb } from '../support/db-fixture';
import { migrateDatabase } from '../support/db-fixture';
import { ArtifactStore } from '@mempengy/core/artifacts';
import { DatabaseComments } from '@mempengy/core/data/database/comments';
import { ClaimStore, locksOf } from '@mempengy/core/claims';
import { artifactTools } from '@mempengy/core/agent/tools/artifact-tools';
import type { Actor } from '@mempengy/shared/actor';

const DOC = '# Brief\n\n## Pricing\n\nTen.\n\n## Risks\n\nChurn.\n';

async function setup() {
  const db = createTestDb();
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const store = new ArtifactStore(wrapTestDb(db));
  const claims = new ClaimStore(new DatabaseClaims(wrapTestDb(db)), () => 'Member');
  store.locks = locksOf(claims, () => undefined);
  const tools = Object.fromEntries(
    artifactTools(store, new DatabaseComments(wrapTestDb(db)), {
      resourceThreadId: (id) => (id.startsWith('m') ? 't1' : id),
      actorOf: (id) => (id.startsWith('m') ? (`agent:${id}` as Actor) : 'persona'),
      claims: { store: claims, areRequired: () => true, changed: () => undefined }
    }).map((tool) => [tool.name, tool])
  );
  const call = async (name: string, args: Record<string, unknown>, thread: string) =>
    String(
      await (tools[name] as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(args, { configurable: { thread_id: thread } })
    );
  const doc = await store.create('t1', 'Brief', DOC);
  const [title, pricing, ten, risks, churn] = await store.listBlocks('t1', doc.id);

  return { store, claims, call, doc, blocks: { title, pricing, ten, risks, churn } };
}

test('a claim holds the ID of its heading block, and block operations inside the section are refused to another member', async () => {
  const { claims, call, doc, blocks } = await setup();
  await call('artifact_claim', { artifact_id: doc.id, part: 'heading:Pricing' }, 'm1');
  assert.deepEqual(
    (await claims.list(doc.id)).map((claim) => claim.blockId),
    [blocks.pricing.id]
  );
  const refused = await call(
    'artifact_block',
    { artifact_id: doc.id, base_revision: 1, operations: [{ op: 'update', block_id: blocks.ten.id, markdown: 'Twelve.' }] },
    'm2'
  );
  assert.match(refused, /heading:Pricing of #\d+ is being edited by/);
  const allowed = await call(
    'artifact_block',
    { artifact_id: doc.id, base_revision: 1, operations: [{ op: 'update', block_id: blocks.churn.id, markdown: 'Churn is high.' }] },
    'm2'
  );
  assert.match(allowed, /^Changed 1 block/);
});

test('updating a heading block renames its lock; deleting it and writing an unrelated heading drops the lock', async () => {
  const { claims, call, doc, blocks } = await setup();
  await call('artifact_claim', { artifact_id: doc.id, part: 'heading:Pricing' }, 'm1');
  await call(
    'artifact_block',
    { artifact_id: doc.id, base_revision: 1, operations: [{ op: 'update', block_id: blocks.pricing.id, markdown: '## Cost' }] },
    'm1'
  );
  assert.deepEqual(
    (await claims.list(doc.id)).map((claim) => [claim.part, claim.blockId]),
    [['heading:Cost', blocks.pricing.id]]
  );
  await call(
    'artifact_block',
    {
      artifact_id: doc.id,
      base_revision: 2,
      operations: [
        { op: 'delete', block_id: blocks.pricing.id },
        { op: 'insert', after: blocks.title.id, markdown: '## Something else' }
      ]
    },
    'm1'
  );
  // The old lock went with its block; the member holds the heading it has just written, a block of its own.
  assert.deepEqual(
    (await claims.list(doc.id)).map((claim) => claim.part),
    ['heading:Something else']
  );
  assert.ok((await claims.list(doc.id)).every((claim) => claim.blockId !== blocks.pricing.id));
});

test('a lock stays on its block when the block moves, and the user is never refused by it', async () => {
  const { store, claims, call, doc, blocks } = await setup();
  await call('artifact_claim', { artifact_id: doc.id, part: 'heading:Risks' }, 'm1');
  await store.saveBlocks('t1', doc.id, [{ kind: 'insert', id: 'user-block', after: blocks.title.id, text: 'Intro by the user.' }]);
  assert.deepEqual(
    (await claims.list(doc.id)).map((claim) => claim.blockId),
    [blocks.risks.id]
  );
  await store.saveBlocks('t1', doc.id, [{ kind: 'update', id: blocks.churn.id, text: 'Churn, edited by the user.' }]);
  assert.match((await store.get('t1', doc.id))!.markdown, /Churn, edited by the user\./);
});
