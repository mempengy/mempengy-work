// The features' data operations, reached as they will be from another machine (everything encoded and decoded), by two users of one
// installation: another user's ID gives nothing and changes nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLoopbackData } from '@mempengy/core/data/loopback';
import type { HostDeps } from '@mempengy/core/contrib-host/host';
import type { MainFeature } from '@mempengy/core/contrib-host/types';
import { computerData } from '@mempengy/features/computer/data';
import { workerData } from '@mempengy/features/worker/data';
import { huddleData } from '@mempengy/features/huddle/data';
import { huddleMain } from '@mempengy/features/huddle/main';
import { visualsData } from '@mempengy/features/visuals/data';
import { computerMain } from '@mempengy/features/computer/main';
import { workerMain } from '@mempengy/features/worker/main';
import { visualsMain } from '@mempengy/features/visuals/main';
import { installation } from '../support/feature-setup';

const ALICE = 'alice';
const BOB = 'bob';

/** A connector that sends every call through an encoded request, as its owner's. */
const connectData: HostDeps['connectData'] = (table, implementation, ownerId) => createLoopbackData(table, implementation, () => ownerId);

async function setUpBoth(feature: MainFeature, more: () => Partial<HostDeps> = () => ({})) {
  const app = installation();
  const alice = await app.setUp(ALICE, feature, { connectData, ...more() });
  const bob = await app.setUp(BOB, feature, { connectData, ...more() });

  return {
    alice,
    bob,
    close: async () => {
      await alice.close();
      await bob.close();
    }
  };
}

test('visuals: what one user showed is nobody else’s to read, list or remove', async () => {
  const core = { frames: { serve: () => undefined }, transcripts: { mentions: () => false } } as never;
  const { alice, bob, close } = await setUpBoth(visualsMain, () => ({ core }));
  const hers = alice.context.dataClient(visualsData.operations);
  const his = bob.context.dataClient(visualsData.operations);
  const bytes = new Uint8Array([0, 1, 2, 255]);
  const id = await alice.run(() => hers.shown.add('chat', [{ name: 'a.png', bytes }]));

  assert.deepEqual(await bob.run(() => his.shown.list()), []);
  assert.equal(await bob.run(() => his.shown.file(id, 'a.png')), null);
  await bob.run(() => his.shown.remove([id]));
  await assert.rejects(async () => bob.run(() => hers.shown.list()), /another user/);

  assert.deepEqual(await alice.run(() => hers.shown.list()), [{ id, threadId: 'chat' }]);
  assert.deepEqual(await alice.run(() => hers.shown.file(id, 'a.png')), bytes);
  await alice.run(() => hers.shown.remove([id]));
  assert.equal(await alice.run(() => hers.shown.file(id, 'a.png')), null);
  await close();
});

test('computer: what one user allowed a chat is nobody else’s', async () => {
  // Only the data is in question, so the working half is left out.
  const feature: MainFeature = { manifest: computerMain.manifest, dataHalf: computerData, setup: () => ({}) };
  const { alice, bob, close } = await setUpBoth(feature);
  const hers = alice.context.dataClient(computerData.operations);
  const his = bob.context.dataClient(computerData.operations);
  await alice.run(() => hers.access.allow('chat'));
  await alice.run(() => hers.access.allowApps('chat', ['terminal']));

  assert.deepEqual(await bob.run(() => his.access.list()), []);
  await bob.run(() => his.access.forget(['chat']));
  // The same chat ID is another row of his, or refused: never hers.
  await bob.run(() => his.access.allowApps('chat', ['finder'])).catch(() => undefined);

  assert.deepEqual(await alice.run(() => hers.access.list()), [{ threadId: 'chat', isAllowed: true, apps: ['terminal'] }]);
  await alice.run(() => hers.access.forget(['chat']));
  assert.deepEqual(await alice.run(() => hers.access.list()), []);
  await close();
});

test('worker: one user’s workers are nobody else’s to see, change or drop', async () => {
  const feature: MainFeature = { manifest: workerMain.manifest, dataHalf: workerData, setup: () => ({}) };
  const { alice, bob, close } = await setUpBoth(feature);
  const hers = alice.context.dataClient(workerData.operations);
  const his = bob.context.dataClient(workerData.operations);
  const worker = { threadId: 'child', parentThreadId: 'parent', name: 'docs', branch: 'b', path: '/nowhere', baseCommit: 'abc' };
  const kept = { ...worker, status: 'running' as const, summary: '', notified: 0, createdAt: 1 };
  await alice.run(() => hers.workers.register(kept));

  assert.deepEqual(await bob.run(() => his.workers.list()), []);
  await bob.run(() => his.workers.change('child', { status: 'discarded', summary: 'gone' }));
  await bob.run(() => his.workers.interrupt(['child']));
  await bob.run(() => his.workers.markTold(['child']));
  await bob.run(() => his.workers.forget('parent'));
  await bob.run(() => his.workers.forget('child'));

  assert.deepEqual(await alice.run(() => hers.workers.list()), [kept]);
  await alice.run(() => hers.workers.interrupt(['child']));
  const [after] = await alice.run(() => hers.workers.list());
  assert.equal(after.status, 'interrupted');
  await alice.run(() => hers.workers.forget('parent'));
  assert.deepEqual(await alice.run(() => hers.workers.list()), []);
  await close();
});

test('huddle: another user’s IDs give nothing and change nothing', async () => {
  const feature: MainFeature = { manifest: huddleMain.manifest, dataHalf: huddleData, setup: () => ({}) };
  const { alice, bob, close } = await setUpBoth(feature);
  const hers = alice.context.dataClient(huddleData.operations);
  const his = bob.context.dataClient(huddleData.operations);
  const huddle = { id: 'h', thread_id: 'chat', status: 'running' as const, goal: 'g', budget_tokens: 1, started_at: 1, ended_at: null, summary: '' };
  await alice.run(async () => {
    await hers.huddles.add(huddle);
    await hers.focus.set('chat', 'critic');
    await hers.hats.add({ id: 'mine', name: 'n', initials: 'n', color: 1, short: '', prompt: 'p', avatar: null, model: null, created_at: 1 });
    await hers.teams.add({ id: 'team', name: 'n', hat_ids: '[]', created_at: 1 });
  });
  const before = await alice.run(() => hers.rows.load());

  const seen = await bob.run(() => his.rows.load());
  assert.deepEqual(Object.values(seen).flat(), []);
  await bob.run(async () => {
    await his.huddles.change('h', { status: 'ended', summary: 'taken' });
    await his.focus.set('chat', null);
    await his.hats.remove('mine');
    await his.teams.change('team', 'taken', '[]');
    await his.teams.remove('team');
    await his.rows.dropChat('chat');
    await his.rows.sweep([]);
  });

  assert.deepEqual(await alice.run(() => hers.rows.load()), before);
  await close();
});
