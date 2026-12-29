// Two members and the user work in one document at once, through the real tools and stores: what a Huddle does, without a model.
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

const BRIEF = '# Brief\n\n## Pricing\n\nTen a seat.\n\n## Risks\n\nChurn.\n\n## Next steps\n\n[[pending: what happens next]]\n';
const HELD = /user is editing/;

async function setup() {
  const db = createTestDb();
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const store = new ArtifactStore(wrapTestDb(db));
  const comments = new DatabaseComments(wrapTestDb(db));
  const names: Record<string, string> = { 'agent:m1': 'Writer', 'agent:m2': 'Critic' };
  const claims = new ClaimStore(new DatabaseClaims(wrapTestDb(db)), (actor) => names[actor] ?? 'Member');
  store.locks = locksOf(claims, () => undefined);
  const tools = Object.fromEntries(
    artifactTools(store, comments, {
      resourceThreadId: (id) => (id.startsWith('m') ? 't1' : id),
      actorOf: (id) => (id.startsWith('m') ? (`agent:${id}` as Actor) : 'persona'),
      claims: { store: claims, areRequired: () => true, changed: () => undefined }
    }).map((tool) => [tool.name, tool])
  );
  const call = async (name: string, args: Record<string, unknown>, member: string) =>
    String(
      await (tools[name] as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(args, { configurable: { thread_id: member } })
    );
  const doc = await store.create('t1', 'Brief', BRIEF);
  const at = async (text: string) => (await store.listBlocks('t1', doc.id)).find((block) => block.text === text)!;

  return { store, comments, claims, call, doc, at };
}

test('two members and the user edit different parts of one document at once, and every edit lands', async () => {
  const { store, comments, claims, call, doc, at } = await setup();
  const comment = await comments.add('t1', doc.id, { quote: 'Churn.', body: 'How much?', author: 'user' });
  const revision = (await store.get('t1', doc.id))!.revision;
  const writer = '## Pricing';
  const critic = '## Risks';

  await Promise.all([
    call('artifact_claim', { artifact_id: doc.id, part: `heading:${writer.slice(3)}` }, 'm1'),
    call('artifact_claim', { artifact_id: doc.id, part: `heading:${critic.slice(3)}` }, 'm2')
  ]);
  // The user types in the last section's pending block, in the middle of it.
  await store.saveBlocks('t1', doc.id, [
    { kind: 'insert', id: 'user-1', after: (await at('[[pending: what happens next]]')).id, text: 'The user adds a line.' }
  ]);

  const results = await Promise.all([
    call(
      'artifact_block',
      {
        artifact_id: doc.id,
        base_revision: revision,
        operations: [{ op: 'update', block_id: (await at('Ten a seat.')).id, markdown: 'Ten a seat, billed yearly.' }]
      },
      'm1'
    ),
    call(
      'artifact_block',
      { artifact_id: doc.id, base_revision: revision, operations: [{ op: 'insert', after: (await at('Churn.')).id, markdown: 'Support load grows.' }] },
      'm2'
    )
  ]);
  assert.ok(
    results.every((result) => result.startsWith('Changed 1 block')),
    results.join('\n')
  );
  const text = (await store.get('t1', doc.id))!.markdown;
  assert.match(text, /Ten a seat, billed yearly\./);
  assert.match(text, /Churn\.\n\nSupport load grows\./);
  assert.match(text, /The user adds a line\./);

  // Each member's edit stays in its own section; the other's is refused, with the holder's name.
  const crossed = await call(
    'artifact_block',
    {
      artifact_id: doc.id,
      base_revision: revision + 3,
      operations: [{ op: 'update', block_id: (await at('Ten a seat, billed yearly.')).id, markdown: 'Free.' }]
    },
    'm2'
  );
  assert.match(crossed, /heading:Pricing of #\d+ is being edited by Writer/);
  // The comment on a block neither member changed is where it was, and the claims are on their own blocks.
  assert.equal((await comments.list('t1', doc.id)).find((each) => each.id === comment.id)!.quote, 'Churn.');
  assert.deepEqual((await claims.list(doc.id)).map((claim) => claim.part).sort(), ['heading:Pricing', 'heading:Risks']);
});

test('the block the user types in is refused to a member, the rest of the section is not, and releasing frees the part', async () => {
  const { store, claims, call, doc, at } = await setup();
  await call('artifact_claim', { artifact_id: doc.id, part: 'heading:Risks' }, 'm2');
  await store.holdCursor('t1', doc.id, { key: (await at('Churn.')).id });
  const refused = await call(
    'artifact_block',
    { artifact_id: doc.id, base_revision: 1, operations: [{ op: 'update', block_id: (await at('Churn.')).id, markdown: 'Churn, rewritten.' }] },
    'm2'
  );
  assert.match(refused, HELD);
  const added = await call(
    'artifact_block',
    { artifact_id: doc.id, base_revision: 1, operations: [{ op: 'insert', after: (await at('Churn.')).id, markdown: 'New risk.' }] },
    'm2'
  );
  assert.match(added, /^Changed 1 block/);
  await call('artifact_release', { artifact_id: doc.id, part: 'heading:Risks' }, 'm2');
  assert.deepEqual(await claims.list(doc.id), []);
  const taken = await call('artifact_claim', { artifact_id: doc.id, part: 'heading:Risks' }, 'm1');
  assert.match(taken, /^Claimed heading:Risks/);
});

test('a member fills the pending section while the user edits another, and a stale base is refused for the block that changed', async () => {
  const { store, call, doc, at } = await setup();
  const [, , ten] = await store.listBlocks('t1', doc.id);
  await call('artifact_claim', { artifact_id: doc.id, part: 'heading:Next steps' }, 'm1');
  await store.saveBlocks('t1', doc.id, [{ kind: 'update', id: ten.id, text: 'Ten a seat, said the user.' }]);
  assert.match(
    await call('artifact_section', { artifact_id: doc.id, heading: 'Next steps', markdown: 'Ship it.\n\nThen measure.' }, 'm1'),
    /^Wrote "Next steps"/
  );
  assert.match((await store.get('t1', doc.id))!.markdown, /Ten a seat, said the user\.\n\n## Risks[\s\S]*## Next steps\n\nShip it\.\n\nThen measure\.\n$/);
  // An agent that read before the user's edit is refused for that block only.
  const stale = await call(
    'artifact_block',
    { artifact_id: doc.id, base_revision: 1, operations: [{ op: 'update', block_id: ten.id, markdown: 'Ten, said the agent.' }] },
    'm2'
  );
  assert.match(stale, /changed|stale|revision/i);
  assert.ok(await at('Ten a seat, said the user.'));
});
