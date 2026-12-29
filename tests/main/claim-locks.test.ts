// Locks on document sections stay with their section as the text changes, and the store itself refuses another agent's change.
import { DatabaseClaims } from '@mempengy/core/data/database/claims';
import { saveText } from './save-text';
import { wrapTestDb } from '../support/db-fixture';
import { replaceByTool } from './edit-text';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../support/db-fixture';
import { migrateDatabase } from '../support/db-fixture';
import { ArtifactStore } from '@mempengy/core/artifacts';
import { DatabaseComments } from '@mempengy/core/data/database/comments';
import { ClaimStore, locksOf } from '@mempengy/core/claims';
import { artifactTools } from '@mempengy/core/agent/tools/artifact-tools';
import type { Actor } from '@mempengy/shared/actor';

const DOC = '# Brief\n\nIntro.\n\n## Pricing\n\nTen.\n\n## Notes\n\nA.\n\n## Notes\n\nB.\n';
const HTML = '<!doctype html><html><body><p>Hi</p></body></html>';
const HELD = /is being edited by Critic/;
const critic: Actor = 'agent:m1';
const legal: Actor = 'agent:m2';

async function setup() {
  const db = createTestDb();
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const store = new ArtifactStore(wrapTestDb(db));
  const claims = new ClaimStore(new DatabaseClaims(wrapTestDb(db)), (actor) => (actor === critic ? 'Critic' : 'Legal'));
  store.locks = locksOf(claims, () => undefined);
  const access = { store: claims, areRequired: () => true, changed: () => undefined };
  const actorOf = (id: string): Actor => (id.startsWith('m') ? `agent:${id}` : 'persona');
  const tools = Object.fromEntries(
    artifactTools(store, new DatabaseComments(wrapTestDb(db)), { resourceThreadId: () => 't1', actorOf, claims: access }).map((each) => [each.name, each])
  );
  const call = async (name: string, args: Record<string, unknown>, thread: string) =>
    String(
      await (tools[name] as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(args, { configurable: { thread_id: thread } })
    );
  const { id } = await store.create('t1', 'Brief', DOC);
  const claim = (part: string, thread = 'm1') => call('artifact_claim', { artifact_id: id, part }, thread);
  const edit = async (oldText: string, newText: string, thread = 'm2') =>
    replaceByTool(call, store, { threadId: 't1', docId: id, thread }, { oldText, newText });
  const text = async () => (await store.get('t1', id))!.markdown;
  const userSaves = async (change: (markdown: string) => string) => await saveText(store, 't1', id, change(await text()));
  const partsOf = async () => (await claims.list(id)).map((held) => `${held.actor} ${held.part}`);

  return { store, claims, id, call, claim, edit, text, userSaves, partsOf };
}

test('renaming a heading keeps its lock, whether the holder or the user renames it', async () => {
  const { claim, edit, userSaves, partsOf } = await setup();
  await claim('heading:Pricing');
  await edit('## Pricing', '## Costs', 'm1');
  assert.deepEqual(await partsOf(), ['agent:m1 heading:Costs']);
  await userSaves((markdown) => markdown.replace('## Costs', '## Fees'));
  assert.deepEqual(await partsOf(), ['agent:m1 heading:Fees']);
  assert.match(await edit('Ten.', 'Twelve.'), HELD);
});

test('two sections with one heading lock apart', async () => {
  const { claim, edit, call, id, partsOf } = await setup();
  assert.match(await claim('heading:Notes#2'), /^Claimed/);
  assert.match(await edit('A.', 'Alpha.'), /Changed/);
  assert.match(await edit('B.', 'Beta.'), HELD);
  assert.match(await claim('heading:Notes#1', 'm2'), /^Claimed/);
  assert.match(await claim('heading:Notes', 'm2'), HELD);
  assert.match(await claim('heading:Notes#3', 'm2'), /There is no part/);
  assert.match(await call('artifact_release', { artifact_id: id, part: 'heading:Notes#2' }, 'm1'), /^Released/);
  assert.ok(!(await partsOf()).some((held) => held.startsWith('agent:m1')));
});

test('writing one of two equal sections takes only that one', async () => {
  const { edit } = await setup();
  await edit('B.', 'Beta.', 'm1');
  assert.match(await edit('A.', 'Alpha.'), /Changed/);
  assert.match(await edit('Beta.', 'Gamma.'), HELD);
});

test('a lock stays on its section when text is added above it or the section is moved', async () => {
  const { claim, edit, userSaves, partsOf } = await setup();
  await claim('heading:Notes#2');
  await userSaves((markdown) => markdown.replace('Intro.', 'Intro.\n\nMore.\n\n## Scope\n\nAll.'));
  assert.match(await edit('B.', 'Beta.'), HELD);
  await claim('heading:Pricing');
  await userSaves((markdown) => `${markdown.replace('## Pricing\n\nTen.\n\n', '')}\n## Pricing\n\nTen.\n`);
  assert.ok((await partsOf()).includes('agent:m1 heading:Pricing'));
  assert.match(await edit('Ten.', 'Twelve.'), HELD);
});

test('the lock of a section the user removes goes with it, and does not pass to the next one', async () => {
  const { claim, userSaves, partsOf } = await setup();
  await claim('heading:Pricing');
  await userSaves((markdown) => markdown.replace('## Pricing\n\nTen.\n\n', ''));
  assert.deepEqual(await partsOf(), []);
});

test('the store refuses another agent, and never the user', async () => {
  const { store, claim, id, text, userSaves } = await setup();
  await claim('heading:Pricing');
  const changed = (await text()).replace('Ten.', 'Twelve.');
  await assert.rejects(() => store.write('t1', id, { markdown: changed, actor: legal }), HELD);
  await assert.rejects(async () => await store.write('t1', id, { markdown: (await text()).replace('## Pricing\n\nTen.\n\n', ''), actor: legal }), HELD);
  await store.write('t1', id, { markdown: changed, actor: critic });
  await userSaves((markdown) => markdown.replace('Twelve.', 'Nine.'));
  assert.match(await text(), /Nine\./);
  const [version] = await store.versions('t1', id);
  await store.restore('t1', id, version.id, { actor: 'user' });
});

test('a canvas under a page lock is not renamed by another agent', async () => {
  const { store, claims } = await setup();
  const canvas = await store.create('t1', 'Mockup', HTML, { kind: 'html' });
  await claims.claim(canvas.id, 'page', critic, 60_000);
  await assert.rejects(() => store.rename('t1', canvas.id, 'Other', { actor: legal }), HELD);
  await store.rename('t1', canvas.id, 'Mine', { actor: 'user' });
});

test('a paragraph is locked on its own, and the rest of its section stays free', async () => {
  const { store, call, id, claim, edit, partsOf, userSaves } = await setup();
  assert.match(await claim('block:Ten dollars'), /There is no part/);
  assert.match(await claim('block:Ten.'), /^Claimed block:Ten\./);
  const ten = (await store.listBlocks('t1', id)).find((block) => block.text === 'Ten.')!;
  const added = { artifact_id: id, base_revision: (await store.get('t1', id))!.revision, operations: [{ op: 'insert', after: ten.id, markdown: 'Per seat.' }] };
  assert.match(await call('artifact_block', added, 'm2'), /Changed/);
  assert.match(await edit('Ten.', 'Twelve.'), HELD);
  await userSaves((markdown) => markdown.replace('Ten.', 'Eleven a seat.'));
  assert.deepEqual(
    (await partsOf()).filter((held) => held.startsWith('agent:m1')),
    ['agent:m1 block:Eleven a seat.']
  );
  assert.match(await edit('Eleven a seat.', 'Nine.'), HELD);
  assert.match(await edit('Per seat.', 'Per user.'), /Changed/);
});

test('a paragraph lock and the lock of its section do not live side by side', async () => {
  const { claim, call, id } = await setup();
  await claim('block:Ten.');
  assert.match(await claim('heading:Pricing', 'm2'), HELD);
  assert.match(await claim('heading:Notes#1', 'm2'), /^Claimed/);
  assert.match(await claim('block:A.'), /is being edited by Legal/);
  assert.match(await call('artifact_release', { artifact_id: id, part: 'block:Ten' }, 'm1'), /^Released block:Ten\./);
  assert.match(await claim('heading:Pricing', 'm2'), /^Claimed/);
});

test('words that two paragraphs share do not name one', async () => {
  const { claim, edit } = await setup();
  await edit('A.', 'Same words.', 'm1');
  await edit('B.', 'Same words.', 'm1');
  assert.match(await claim('block:Same words'), /2 paragraphs/);
});

test('a member that cannot take a section takes the paragraph it wrote in it', async () => {
  const { claim, edit, userSaves, partsOf } = await setup();
  await userSaves((markdown) => markdown.replace('Ten.', 'Ten.\n\nMonthly.'));
  await claim('block:Ten.');
  assert.match(await edit('Monthly.', 'Yearly.'), /Changed/);
  assert.deepEqual(await partsOf(), ['agent:m1 block:Ten.', 'agent:m2 block:Yearly.']);
});

test('text before the first section is locked by paragraph', async () => {
  const { edit, partsOf } = await setup();
  await edit('Intro.', 'Summary.', 'm1');
  assert.deepEqual(await partsOf(), ['agent:m1 block:Summary.']);
});
