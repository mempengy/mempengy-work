import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../src/main/migrations';
import { ArtifactStore } from '../../src/main/artifacts';
import { CommentStore } from '../../src/main/comments';
import { ClaimStore } from '../../src/main/claims';
import { artifactTools } from '../../src/main/agent/tools/artifact-tools';
import type { Actor } from '../../src/shared/actor';

const HTML = '<!doctype html><html><body><p>Hi</p></body></html>';

function setup(areRequired: boolean) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t1', 'T', 'm', 1, 1)").run();
  const store = new ArtifactStore(db);
  const names: Record<string, string> = { 'member:m1': 'Critic', 'member:m2': 'Legal' };
  const claims = new ClaimStore(db, (actorId: Actor) => names[actorId] ?? 'Member');
  const tools = Object.fromEntries(
    artifactTools(store, new CommentStore(db), {
      resourceThreadId: (id) => (id.startsWith('m') ? 't1' : id),
      actorOf: (id) => (id.startsWith('m') ? (`member:${id}` as Actor) : 'persona'),
      claims: { store: claims, areRequired: () => areRequired, changed: () => undefined }
    }).map((tool) => [tool.name, tool])
  );
  const call = async (name: string, args: Record<string, unknown>, thread: string) =>
    String(
      await (tools[name] as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(args, { configurable: { thread_id: thread } })
    );

  return { store, claims, call };
}

test('a member claims a part through the tool, and a second claim is refused with the name', async () => {
  const { store, call } = setup(false);
  const doc = store.create('t1', 'Brief', '# Pricing\n\nText.\n');
  assert.match(
    await call('artifact_claim', { artifact_id: doc.id, part: 'heading:Pricing' }, 'm1'),
    /^Claimed heading:Pricing of #\d+ "Brief" until \d\d:\d\d/
  );
  assert.match(await call('artifact_claim', { artifact_id: doc.id, part: 'heading:Pricing' }, 'm2'), /is being edited by Critic until/);
});

test('artifact_read names who is editing each claimed part', async () => {
  const { store, call } = setup(false);
  const doc = store.create('t1', 'Brief', '# Pricing\n\nText.\n');
  await call('artifact_claim', { artifact_id: doc.id, part: 'heading:Pricing' }, 'm1');
  const read = await call('artifact_read', { artifact_id: doc.id }, 'm2');
  assert.match(read, /^# artifact #\d+ "Brief" \(version 1, by [^)]+\)\nBeing edited: Pricing by Critic \(until \d\d:\d\d\)\.\n\n# Pricing/);
});

test('while a huddle runs, a member must hold the page claim before it replaces a canvas', async () => {
  const { store, call } = setup(true);
  const canvas = store.create('t1', 'Mockup', HTML, { kind: 'html' });
  const refused = await call('html_update', { artifact_id: canvas.id, title: 'Mockup', html: HTML }, 'm1');
  assert.match(refused, /Claim this page first with artifact_claim part page\./);
  await call('artifact_claim', { artifact_id: canvas.id, part: 'page' }, 'm1');
  assert.match(await call('html_update', { artifact_id: canvas.id, title: 'Mockup', html: HTML }, 'm1'), /^Updated canvas/);
});

test('without a huddle, a canvas is replaced without a claim, and the facilitator is not asked for one', async () => {
  const { store, call } = setup(false);
  const canvas = store.create('t1', 'Mockup', HTML, { kind: 'html' });
  assert.match(await call('html_update', { artifact_id: canvas.id, title: 'Mockup', html: HTML }, 'm1'), /^Updated canvas/);
  const { store: s2, call: c2 } = setup(true);
  const canvas2 = s2.create('t1', 'Mockup', HTML, { kind: 'html' });
  assert.match(await c2('html_update', { artifact_id: canvas2.id, title: 'Mockup', html: HTML }, 't1'), /^Updated canvas/);
});
