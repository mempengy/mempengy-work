import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { draftPrompt } from '@mempengy/core/instructions';
import { threadSandbox } from '@mempengy/core/thread-sandbox';
import { openStores } from '../support/stores';

const shared = { enabled: true, network: false, registries: true };

async function chatWithHelpers() {
  const { threads } = openStores();
  const chat = await threads.create(null, 'm', { mode: 'code' });
  const side = await threads.create(null, 'm', { parentId: chat.id });
  await threads.markSideChat(side.id, { type: 'chat', label: 'Chat', quote: '' });
  const worker = await threads.create(null, 'm', { mode: 'code', parentId: chat.id });
  await threads.setKind(worker.id, 'worker');

  return { threads, chat, side, worker, sandboxOf: threadSandbox({ sandbox: shared }, threads) };
}

test('a chat follows the setting until it chooses, and only on or off changes', async () => {
  const { threads, chat, sandboxOf } = await chatWithHelpers();
  assert.deepEqual(sandboxOf(chat.id), shared);
  await threads.setSandbox(chat.id, false);
  assert.deepEqual(sandboxOf(chat.id), { ...shared, enabled: false });
  assert.deepEqual(sandboxOf(undefined), shared);
});

test('side chats and workers follow their parent, a worker until it chooses for itself', async () => {
  const { threads, chat, side, worker, sandboxOf } = await chatWithHelpers();
  await threads.setSandbox(chat.id, false);
  assert.equal(sandboxOf(side.id).enabled, false);
  assert.equal(sandboxOf(worker.id).enabled, false);
  assert.deepEqual((await threads.sandboxFollowers(chat.id)).sort(), [chat.id, side.id, worker.id].sort());

  await threads.setSandbox(worker.id, true);
  assert.equal(sandboxOf(worker.id).enabled, true);
  assert.deepEqual((await threads.sandboxFollowers(chat.id)).sort(), [chat.id, side.id].sort());
});

test('a fork copies the choice and then keeps its own', async () => {
  const { threads, chat, sandboxOf } = await chatWithHelpers();
  await threads.setSandbox(chat.id, false);
  const fork = await threads.clone(chat.id);
  await threads.setSandbox(chat.id, true);
  assert.equal(sandboxOf(fork.id).enabled, false);
});

test('a draft is written from the project files, never from hidden ones', () => {
  const folder = mkdtempSync(join(tmpdir(), 'pengy-draft-'));
  writeFileSync(join(folder, 'README.md'), 'Build with make.');
  writeFileSync(join(folder, '.env'), 'TOKEN=secret');
  const prompt = draftPrompt(folder, 'shared');
  assert.match(prompt, /Build with make\./);
  assert.doesNotMatch(prompt, /secret|\.env/);
});
