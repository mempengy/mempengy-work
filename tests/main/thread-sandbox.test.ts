import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { draftPrompt } from '../../src/main/instructions';
import { threadSandbox } from '../../src/main/thread-sandbox';
import { WorkerStore } from '../../src/main/workers/store';
import { openStores } from '../support/stores';

const shared = { enabled: true, network: false, registries: true };

function chatWithHelpers() {
  const { db, threads } = openStores();
  const chat = threads.create(null, 'm', { mode: 'code' });
  const side = threads.create(null, 'm', { parentId: chat.id });
  threads.markSideChat(side.id, { type: 'chat', label: 'Chat', quote: '' });
  const worker = threads.create(null, 'm', { mode: 'code', parentId: chat.id });
  new WorkerStore(db, tmpdir()).register({ threadId: worker.id, parentThreadId: chat.id, name: 'w', branch: 'b', path: '/tmp/w', baseCommit: 'c' });

  return { threads, chat, side, worker, sandboxOf: threadSandbox({ sandbox: shared }, threads) };
}

test('a chat follows the setting until it chooses, and only on or off changes', () => {
  const { threads, chat, sandboxOf } = chatWithHelpers();
  assert.deepEqual(sandboxOf(chat.id), shared);
  threads.setSandbox(chat.id, false);
  assert.deepEqual(sandboxOf(chat.id), { ...shared, enabled: false });
  assert.deepEqual(sandboxOf(undefined), shared);
});

test('side chats and workers follow their parent, a worker until it chooses for itself', () => {
  const { threads, chat, side, worker, sandboxOf } = chatWithHelpers();
  threads.setSandbox(chat.id, false);
  assert.equal(sandboxOf(side.id).enabled, false);
  assert.equal(sandboxOf(worker.id).enabled, false);
  assert.deepEqual(threads.sandboxFollowers(chat.id).sort(), [chat.id, side.id, worker.id].sort());

  threads.setSandbox(worker.id, true);
  assert.equal(sandboxOf(worker.id).enabled, true);
  assert.deepEqual(threads.sandboxFollowers(chat.id).sort(), [chat.id, side.id].sort());
});

test('a fork copies the choice and then keeps its own', () => {
  const { threads, chat, sandboxOf } = chatWithHelpers();
  threads.setSandbox(chat.id, false);
  const fork = threads.clone(chat.id);
  threads.setSandbox(chat.id, true);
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
