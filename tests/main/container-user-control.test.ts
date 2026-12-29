// Window calls in the control plane: answered from a user's data with no container, and seen by the container that comes next.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runAsOwner } from '@mempengy/core/ownership';
import { joinContainer, startControlPlane, type TestControlPlane } from '../support/control-plane';

const ask = <Result>(plane: TestControlPlane, ownerId: string, channel: string, ...args: unknown[]) =>
  plane.answer({ ownerId, senderId: 'window', channel, args }) as Promise<Result>;

const startedBy = (plane: TestControlPlane) => plane.started.length;

test('settings changed in a window are saved as the user’s and reach the next container, without starting one', async () => {
  const plane = await startControlPlane('hostile');
  await ask(plane, 'alice', 'instructions:setGlobal', 'alice-only instructions');
  await ask(plane, 'alice', 'contrib:memory:list');

  const mine = await ask<{ instructions: string }>(plane, 'alice', 'settings:get');
  const theirs = await ask<{ instructions: string }>(plane, 'bob', 'settings:get');
  assert.equal(mine.instructions, 'alice-only instructions');
  assert.equal(theirs.instructions, '');
  assert.equal(startedBy(plane), 0);

  const alice = await joinContainer(plane, 'alice');
  const setup = await alice.value<{ settings: { instructions: string } }>('setup.read', []);
  assert.equal(setup.settings.instructions, 'alice-only instructions');
});

test('two servers changing different settings lose neither', async () => {
  const plane = await startControlPlane('hostile');
  await ask(plane, 'alice', 'instructions:setGlobal', 'first');
  // A change made elsewhere between this server's reads.
  await plane.documents.update('alice', (files) => {
    const settings = JSON.parse(files.read('settings.json')!) as Record<string, unknown>;
    files.write('settings.json', JSON.stringify({ ...settings, ollamaUrl: 'http://elsewhere.example' }));
  });
  await ask(plane, 'alice', 'settings:setContextLimit', 'ollama:x', 1234);

  const settings = await ask<{ instructions: string; ollamaUrl: string }>(plane, 'alice', 'settings:get');
  assert.equal(settings.instructions, 'first');
  assert.equal(settings.ollamaUrl, 'http://elsewhere.example');
});

test('projects, chats and what is at rest are answered from the data, and one user sees none of another’s', async () => {
  const plane = await startControlPlane('hostile');
  const workspace = await ask<{ createdId: string }>(plane, 'alice', 'workspaces:create', 'Plans');
  await ask(plane, 'alice', 'projects:create', workspace.createdId, 'Secret project', '', null, 'work', []);
  const { id: chat } = await runAsOwner('alice', () =>
    plane.stores.threads.create({
      title: 'Chat',
      titleSource: 'default',
      workspace: null,
      model: '',
      projectId: null,
      parentId: null,
      workspaceId: workspace.createdId,
      mode: 'work',
      permission: null,
      sandbox: null
    })
  );

  const snapshot = await ask<{ state: { blocks: unknown[] } }>(plane, 'alice', 'chat:snapshot', chat);
  assert.deepEqual(snapshot.state.blocks, []);
  await assert.rejects(ask(plane, 'bob', 'chat:snapshot', chat), /Chat not found/);
  assert.doesNotMatch(JSON.stringify(await ask(plane, 'bob', 'workspaces:list')), /Secret project/);
  assert.equal(startedBy(plane), 0);
});

test('a call that needs the agent starts a container, and one for the desktop is refused', async () => {
  const plane = await startControlPlane('hostile');
  void ask(plane, 'alice', 'agent:send', randomUUID(), 'hello', []).catch(() => undefined);
  await assert.rejects(ask(plane, 'alice', 'projects:pickFolder'), /does not answer/);
  while (!startedBy(plane)) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  assert.equal(startedBy(plane), 1);
});
