// Each way a claim used to let another member's change through, or failed to hold.
import { DatabaseClaims } from '@mempengy/core/data/database/claims';
import { replaceByTool } from './edit-text';
import { wrapTestDb } from '../support/db-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../support/db-fixture';
import { migrateDatabase } from '../support/db-fixture';
import { ArtifactStore } from '@mempengy/core/artifacts';
import { DatabaseComments } from '@mempengy/core/data/database/comments';
import { CLAIM_TTL_MS, ClaimStore, locksOf } from '@mempengy/core/claims';
import { ArtifactSession } from '@mempengy/core/agent/tools/artifact-session';
import { artifactFlowTools } from '@mempengy/features/flow/server/tools';
import { flowPartRules } from '@mempengy/features/flow/server/claim-rules';
import { registerPartRules } from '@mempengy/core/agent/tools/claim-rules';
import { officePartRules } from '@mempengy/features/office/server/claim-rules';
import { artifactHtmlTools } from '@mempengy/features/html/server/tools';
import { artifactTools } from '@mempengy/core/agent/tools/artifact-tools';
import { officeTools } from '@mempengy/features/office/server/tools';
import type { Actor } from '@mempengy/shared/actor';

const DOC = '# Brief\n\n## Pricing\n\nTen.\n\n## Risks\n\nChurn.\n\n## Notes\n\nA.\n\n## Notes\n\nB.\n';
const HTML = '<!doctype html><html><body><p>Hi</p></body></html>';
const FLOW_NODES = [
  { id: 'a', label: 'Start' },
  { id: 'b', label: 'End' }
];

async function setup({ isHuddle = true } = {}) {
  const db = createTestDb();
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const store = new ArtifactStore(wrapTestDb(db));
  const clock = { now: 1_000_000 };
  const waiting = new Set<Actor>();
  const claims = new ClaimStore(
    new DatabaseClaims(wrapTestDb(db), () => clock.now),
    (actor) => (actor === 'agent:m1' ? 'Critic' : 'Legal'),
    () => clock.now,
    (actor) => waiting.has(actor)
  );
  const actorOf = (id: string): Actor => (id.startsWith('m') ? `agent:${id}` : 'persona');
  const resourceThreadId = (id: string) => (id.startsWith('m') ? 't1' : id);
  store.locks = locksOf(claims, () => undefined);
  registerPartRules('flow', flowPartRules);
  registerPartRules('file', officePartRules);
  const access = { store: claims, areRequired: () => isHuddle, changed: () => undefined };
  const tools = Object.fromEntries(
    [
      ...artifactTools(store, new DatabaseComments(wrapTestDb(db)), { resourceThreadId, actorOf, claims: access }),
      ...officeTools(store, resourceThreadId, undefined, { actorOf, claims: access }),
      ...artifactFlowTools(new ArtifactSession(store, new DatabaseComments(wrapTestDb(db)), access, { resourceThreadId, actorOf })),
      ...artifactHtmlTools(new ArtifactSession(store, new DatabaseComments(wrapTestDb(db)), access, { resourceThreadId, actorOf }))
    ].map((each) => [each.name, each])
  );
  const call = async (name: string, args: Record<string, unknown>, thread: string) =>
    String(
      await (tools[name] as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(args, { configurable: { thread_id: thread } })
    );
  const doc = async () => await store.create('t1', 'Brief', DOC);
  const claim = (artifactId: number, part: string, thread = 'm1') => call('artifact_claim', { artifact_id: artifactId, part }, thread);
  const edit = async (artifactId: number, oldText: string, newText: string, thread = 'm2') =>
    replaceByTool(call, store, { threadId: 't1', docId: artifactId, thread }, { oldText, newText });
  const partsOf = async (artifactId: number) => (await claims.list(artifactId)).map((held) => `${held.actor} ${held.part}`);

  return { store, claims, clock, waiting, call, doc, claim, edit, partsOf };
}

const HELD = /is being edited by Critic/;

test('a claim on a part that does not exist is refused, and says what there is', async () => {
  const { doc, claim, partsOf } = await setup();
  const { id } = await doc();
  for (const part of ['Pricing!', 'heading:Prices', 'slide:1', 'node:a']) {
    const said = await claim(id, part);
    assert.match(said, /heading:Pricing, heading:Risks/, part);
    assert.match(said, /^Error/, part);
  }

  assert.deepEqual(await partsOf(id), []);
});

test('a heading is matched the same way however it is written', async () => {
  const { doc, claim, call, edit, partsOf } = await setup();
  const { id } = await doc();
  await claim(id, 'Heading: pricing ');
  assert.deepEqual(await partsOf(id), ['agent:m1 heading:Pricing']);
  assert.match(await edit(id, 'Ten.', 'Twelve.'), HELD);
  assert.match(await call('artifact_release', { artifact_id: id, part: 'heading:PRICING' }, 'm1'), /^Released/);
  assert.deepEqual(await partsOf(id), []);
});

test('releasing what you do not hold says so', async () => {
  const { doc, claim, call } = await setup();
  const { id } = await doc();
  await claim(id, 'heading:Pricing');
  assert.match(await call('artifact_release', { artifact_id: id, part: 'heading:Risks' }, 'm1'), /^Error.*heading:Pricing/);
});

test('a claim covers every section with its heading', async () => {
  const { doc, claim, edit } = await setup();
  const { id } = await doc();
  await claim(id, 'heading:Notes');
  assert.match(await edit(id, 'B.', 'C.'), HELD);
});

test('a member holds the section it writes during a huddle, without claiming it first', async () => {
  const { doc, edit, partsOf } = await setup();
  const { id } = await doc();
  await edit(id, 'Ten.', 'Twelve.', 'm1');
  assert.deepEqual(await partsOf(id), ['agent:m1 heading:Pricing']);
  assert.match(await edit(id, 'Twelve.', 'Nine.', 'm2'), HELD);
  assert.match(await edit(id, 'Churn.', 'Churn and price.', 'm2'), /Changed/);
});

test('outside a huddle a write claims nothing, and neither does the facilitator', async () => {
  const solo = await setup({ isHuddle: false });
  const first = await solo.doc();
  await solo.edit(first.id, 'Ten.', 'Twelve.', 'm1');
  assert.deepEqual(await solo.partsOf(first.id), []);
  const { doc, edit, partsOf } = await setup();
  const { id } = await doc();
  await edit(id, 'Ten.', 'Twelve.', 't1');
  assert.deepEqual(await partsOf(id), []);
});

test('a rename is refused while another member holds the page or the title, not a section', async () => {
  for (const [part, isRefused] of [
    ['page', true],
    ['heading:Brief', true],
    ['heading:Pricing', false]
  ] as const) {
    const { doc, claim, call } = await setup();
    const { id } = await doc();
    await claim(id, part);
    const said = await call('artifact_rename', { artifact_id: id, title: 'Other' }, 'm2');
    assert.match(said, isRefused ? HELD : /^Renamed/, part);
  }
});

test('a claimed flow node is not changed by another member, by patch, rewrite or replacement', async () => {
  const { call, claim, store } = await setup();
  await call('flow_create', { title: 'Flow', nodes: FLOW_NODES, edges: [] }, 't1');
  const [{ id }] = await store.list('t1');
  await claim(id, 'node:a');
  const relabel = (nodeId: string, label: string) => ({ artifact_id: id, ops: [{ op: 'update_node', id: nodeId, changes: { label } }] });
  assert.match(await call('flow_patch', relabel('a', 'Begin'), 'm2'), HELD);
  const nodes = [{ id: 'a', label: 'Begin' }, FLOW_NODES[1]];
  assert.match(await call('flow_create', { title: 'Flow', nodes, edges: [], replace: true }, 'm2'), HELD);
  assert.match(await call('flow_update', { artifact_id: id, nodes, edges: [] }, 'm2'), /^Error/);
  assert.match(await call('flow_patch', relabel('b', 'Done'), 'm2'), /^Patched/);
});

test('a canvas another member holds is not replaced by creating it again', async () => {
  const { call, claim, store } = await setup();
  const canvas = await store.create('t1', 'Mockup', HTML, { kind: 'html' });
  await claim(canvas.id, 'page');
  const html = HTML.replace('Hi', 'Bye');
  assert.match(await call('html_create', { title: 'Mockup', html, replace: true }, 'm2'), HELD);
});

test('a claimed range or slide is not written by another member', async () => {
  const { call, claim, store } = await setup();
  await call(
    'office_create',
    {
      format: 'xlsx',
      title: 'Sheet',
      sheets: [
        {
          name: 'Rev',
          rows: [
            ['a', 'b'],
            [1, 2]
          ]
        }
      ]
    },
    't1'
  );
  const slides = [
    { layout: 'title', title: 'One' },
    { layout: 'bullets', title: 'Two', bullets: ['alpha'] }
  ];
  await call('office_create', { format: 'pptx', title: 'Deck', slides }, 't1');
  const list186 = await store.list('t1');
  const [book, deck] = ['xlsx', 'pptx'].map((format) => list186.find((each) => each.format === format)!.id);

  assert.match(await claim(book, 'range:Nope!A1'), /^Error.*Rev/);
  assert.match(await claim(deck, 'slide:9'), /^Error.*slide:1/);
  await claim(book, 'range:rev!A1:A2');
  await claim(deck, 'slide:2');

  assert.match(await call('office_xlsx_write', { artifact_id: book, cells: [{ cell: 'A2', value: 9 }] }, 'm2'), HELD);
  assert.match(await call('office_xlsx_write', { artifact_id: book, cells: [{ cell: 'B2', value: 9 }] }, 'm2'), /^Updated/);
  assert.match(await call('office_replace', { artifact_id: deck, edits: [{ find: 'alpha', replace: 'beta' }] }, 'm2'), HELD);
  assert.match(await call('office_replace', { artifact_id: deck, edits: [{ find: 'One', replace: 'First' }] }, 'm2'), /^Updated/);
  assert.match(await call('office_pptx_replace_slide', { artifact_id: deck, slide: 2, spec: slides[0] }, 'm2'), HELD);
  assert.match(await call('office_create', { format: 'pptx', title: 'Deck', slides, replace: true }, 'm2'), HELD);
});

test('working on an artifact renews the claims held on it', async () => {
  const { doc, claim, call, clock, partsOf } = await setup();
  const { id } = await doc();
  await claim(id, 'heading:Pricing');
  clock.now += CLAIM_TTL_MS - 1;
  await call('artifact_read', { artifact_id: id }, 'm1');
  clock.now += CLAIM_TTL_MS - 1;
  assert.deepEqual(await partsOf(id), ['agent:m1 heading:Pricing']);
  clock.now += 2;
  assert.deepEqual(await partsOf(id), []);
});

test('the claim of a member that waits for an answer holds past its time', async () => {
  const { doc, claim, edit, clock, waiting } = await setup();
  const { id } = await doc();
  await claim(id, 'heading:Pricing');
  waiting.add('agent:m1');
  clock.now += CLAIM_TTL_MS * 3;
  assert.match(await edit(id, 'Ten.', 'Twelve.'), /Critic until they have their answer/);
  waiting.delete('agent:m1');
  assert.match(await edit(id, 'Ten.', 'Twelve.'), /Changed/);
});
