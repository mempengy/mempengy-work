import { DatabaseClaims } from '@mempengy/core/data/database/claims';
import { test } from 'node:test';
import { wrapTestDb } from '../support/db-fixture';
import { replaceByTool } from './edit-text';
import assert from 'node:assert/strict';
import { createTestDb } from '../support/db-fixture';
import { migrateDatabase } from '../support/db-fixture';
import { ArtifactStore } from '@mempengy/core/artifacts';
import { DatabaseComments } from '@mempengy/core/data/database/comments';
import { ClaimStore, locksOf } from '@mempengy/core/claims';
import { artifactTools } from '@mempengy/core/agent/tools/artifact-tools';
import { ArtifactSession } from '@mempengy/core/agent/tools/artifact-session';
import { artifactHtmlTools } from '@mempengy/features/html/server/tools';
import type { Actor } from '@mempengy/shared/actor';

const HTML = '<!doctype html><html><body><p>Hi</p></body></html>';

async function setup(areRequired: boolean) {
  const db = createTestDb();
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const store = new ArtifactStore(wrapTestDb(db));
  const names: Record<string, string> = { 'agent:m1': 'Critic', 'agent:m2': 'Legal' };
  const claims = new ClaimStore(new DatabaseClaims(wrapTestDb(db)), (actorId: Actor) => names[actorId] ?? 'Member');
  store.locks = locksOf(claims, () => undefined);
  const options = {
    resourceThreadId: (id: string) => (id.startsWith('m') ? 't1' : id),
    actorOf: (id: string) => (id.startsWith('m') ? (`agent:${id}` as Actor) : ('persona' as Actor)),
    claims: { store: claims, areRequired: () => areRequired, changed: () => undefined }
  };
  const comments = new DatabaseComments(wrapTestDb(db));
  const tools = Object.fromEntries(
    [...artifactTools(store, comments, options), ...artifactHtmlTools(new ArtifactSession(store, comments, options.claims, options))].map((tool) => [
      tool.name,
      tool
    ])
  );
  const call = async (name: string, args: Record<string, unknown>, thread: string) =>
    String(
      await (tools[name] as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(args, { configurable: { thread_id: thread } })
    );

  return { store, claims, call };
}

test('a member claims a part through the tool, and a second claim is refused with the name', async () => {
  const { store, call } = await setup(false);
  const doc = await store.create('t1', 'Brief', '# Pricing\n\nText.\n');
  assert.match(
    await call('artifact_claim', { artifact_id: doc.id, part: 'heading:Pricing' }, 'm1'),
    /^Claimed heading:Pricing of #\d+ "Brief" until \d\d:\d\d/
  );
  assert.match(await call('artifact_claim', { artifact_id: doc.id, part: 'heading:Pricing' }, 'm2'), /is being edited by Critic until/);
});

test('artifact_read names who is editing each claimed part', async () => {
  const { store, call } = await setup(false);
  const doc = await store.create('t1', 'Brief', '# Pricing\n\nText.\n');
  await call('artifact_claim', { artifact_id: doc.id, part: 'heading:Pricing' }, 'm1');
  const read = await call('artifact_read', { artifact_id: doc.id }, 'm2');
  assert.match(
    read,
    /^# artifact #\d+ "Brief" \(version 1, revision 1, by [^)]+\)\nBeing edited: Pricing by Critic \(until \d\d:\d\d\)\.\n\n\[[^\]]+\] # Pricing/
  );
});

test('while a huddle runs, a member must hold the page claim before it replaces a canvas', async () => {
  const { store, call } = await setup(true);
  const canvas = await store.create('t1', 'Mockup', HTML, { kind: 'html' });
  const refused = await call('html_update', { artifact_id: canvas.id, title: 'Mockup', html: HTML }, 'm1');
  assert.match(refused, /Claim this page first with artifact_claim part page\./);
  await call('artifact_claim', { artifact_id: canvas.id, part: 'page' }, 'm1');
  assert.match(await call('html_update', { artifact_id: canvas.id, title: 'Mockup', html: HTML }, 'm1'), /^Updated canvas/);
});

test('without a huddle, a canvas is replaced without a claim, and the facilitator is not asked for one', async () => {
  const { store, call } = await setup(false);
  const canvas = await store.create('t1', 'Mockup', HTML, { kind: 'html' });
  assert.match(await call('html_update', { artifact_id: canvas.id, title: 'Mockup', html: HTML }, 'm1'), /^Updated canvas/);
  const { store: s2, call: c2 } = await setup(true);
  const canvas2 = await s2.create('t1', 'Mockup', HTML, { kind: 'html' });
  assert.match(await c2('html_update', { artifact_id: canvas2.id, title: 'Mockup', html: HTML }, 't1'), /^Updated canvas/);
});

const BRIEF = '# Brief\n\n## Pricing\n\n[[pending: prices]]\n\n## Risks\n\n[[pending: risks]]\n';

test('two members write their own sections of one document at the same time, and both land', async () => {
  const { store, call } = await setup(true);
  const doc = await store.create('t1', 'Brief', BRIEF);
  await Promise.all([
    call('artifact_claim', { artifact_id: doc.id, part: 'heading:Pricing' }, 'm1'),
    call('artifact_claim', { artifact_id: doc.id, part: 'heading:Risks' }, 'm2')
  ]);
  await Promise.all([
    call('artifact_section', { artifact_id: doc.id, heading: 'Pricing', markdown: 'Ten a seat.' }, 'm1'),
    call('artifact_section', { artifact_id: doc.id, heading: 'Risks', markdown: 'Churn.' }, 'm2')
  ]);
  assert.match((await store.get('t1', doc.id))!.markdown, /## Pricing\n\nTen a seat\.\n\n## Risks\n\nChurn\./);
});

test('a write to a section another member holds changes nothing', async () => {
  const { store, call } = await setup(true);
  const doc = await store.create('t1', 'Brief', '# Brief\n\n## Pricing\n\nTen.\n\n## Risks\n\nChurn.\n');
  await call('artifact_claim', { artifact_id: doc.id, part: 'heading:Pricing' }, 'm1');
  const before = (await store.get('t1', doc.id))!.markdown;
  const held = /heading:Pricing of #\d+ is being edited by Critic until/;
  const replace = (oldText: string, newText: string, thread: string) =>
    replaceByTool(call, store, { threadId: 't1', docId: doc.id, thread }, { oldText, newText });
  assert.match(await replace('Ten.', 'Twelve.', 'm2'), held);
  assert.match(await replace('## Pricing', '## Cost', 'm2'), held);
  assert.match(await call('artifact_create', { title: 'Brief', markdown: '# Brief\n\nRewritten.\n', replace: true }, 'm2'), held);

  assert.equal((await store.get('t1', doc.id))!.markdown, before);
  assert.match(await replace('Churn.', 'Churn and price.', 'm2'), /Changed/);
  assert.match(await replace('Ten.', 'Twelve.', 'm1'), /Changed/);
});

test("a claim that overlaps another member's is refused, whether it is wider or spelled differently", async () => {
  const { store, call } = await setup(true);
  const doc = await store.create('t1', 'Brief', '# Brief\n\n## Pricing\n\n### Tiers\n\nTwo.\n\n## Risks\n\nChurn.\n');
  await call('artifact_claim', { artifact_id: doc.id, part: 'heading:Tiers' }, 'm1');
  for (const part of ['heading:Pricing', 'heading:tiers', 'page']) {
    assert.match(await call('artifact_claim', { artifact_id: doc.id, part }, 'm2'), /it overlaps/);
  }

  assert.match(await call('artifact_claim', { artifact_id: doc.id, part: 'heading:Risks' }, 'm2'), /^Claimed/);
});
