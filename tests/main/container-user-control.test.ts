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
  const plane = await startControlPlane('windows');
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
  const plane = await startControlPlane('windows');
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
  const plane = await startControlPlane('windows');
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
  const plane = await startControlPlane('windows');
  void ask(plane, 'alice', 'agent:send', randomUUID(), 'hello', []).catch(() => undefined);
  await assert.rejects(ask(plane, 'alice', 'projects:pickFolder'), /does not answer/);
  while (!startedBy(plane)) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  assert.equal(startedBy(plane), 1);
});

interface Tree {
  createdId: string;
  projects: { id: string; folderPath: string | null; remoteUrl: string | null }[];
}

test('a repository named for a project is kept as its address, without the sign-in in it, and a folder of the server is refused', async () => {
  const plane = await startControlPlane('windows');
  const { createdId: workspace } = await ask<Tree>(plane, 'alice', 'workspaces:create', 'Code');
  const made = await ask<Tree>(plane, 'alice', 'projects:create', workspace, 'App', '', 'https://ana:token@git.example/a/app.git', 'code', []);
  const project = () => ask<Tree>(plane, 'alice', 'workspaces:list').then((tree) => tree.projects.find((each) => each.id === made.createdId)!);
  const linked = await project();
  assert.deepEqual([linked.folderPath, linked.remoteUrl], [null, 'https://git.example/a/app.git']);

  // A form sends no folder for a linked repository, which must not unlink it; another address replaces it.
  await ask(plane, 'alice', 'projects:update', made.createdId, { name: 'Renamed', folderPath: null, extraFolders: [] });
  const renamed = await project();
  assert.equal(renamed.remoteUrl, 'https://git.example/a/app.git');
  await ask(plane, 'alice', 'projects:update', made.createdId, { folderPath: 'git@git.example:a/other.git' });
  const relinked = await project();
  assert.equal(relinked.remoteUrl, 'git@git.example:a/other.git');

  await assert.rejects(ask(plane, 'alice', 'projects:create', workspace, 'Mine', '', '/etc', 'code', []), /\/etc is not a Git repository URL/);
  await assert.rejects(ask(plane, 'alice', 'projects:update', made.createdId, { extraFolders: ['/etc'] }), /etc/);
  await ask(plane, 'alice', 'projects:create', workspace, 'Empty', '', null, 'code', []);
  assert.equal(startedBy(plane), 0);
});

test('a container records where a project was first pushed to, and changes no address the person gave', async () => {
  const plane = await startControlPlane('windows');
  const { createdId: workspace } = await ask<Tree>(plane, 'alice', 'workspaces:create', 'Code');
  const { createdId: id } = await ask<Tree>(plane, 'alice', 'projects:create', workspace, 'New', '', null, 'code', []);
  const alice = await joinContainer(plane, 'alice');
  const bob = await joinContainer(plane, 'bob');
  const remoteUrl = () => alice.value<{ remoteUrl: string | null }>('projects.get', [id]).then((project) => project.remoteUrl);

  await bob.value('projects.recordRemoteUrl', [id, 'https://git.example/bob/theirs'], randomUUID());
  assert.equal(await remoteUrl(), null);
  await alice.value('projects.recordRemoteUrl', [id, 'https://git.example/a/first'], randomUUID());
  await alice.value('projects.recordRemoteUrl', [id, 'https://git.example/a/second'], randomUUID());
  assert.equal(await remoteUrl(), 'https://git.example/a/first');
  const refused = await alice.ask('projects.recordRemoteUrl', [id, '/etc'], randomUUID());
  assert.ok(!refused.isOk);
});
