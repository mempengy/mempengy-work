// The control plane as a container reaches it, over HTTP and the event connection: what it keeps for a user, what a container may ask,
// and that nothing of one user's is another's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { DOCUMENTS_DIR } from '@mempengy/core/container/control/documents';
import { REFUSED_FEATURE_OPERATIONS, REFUSED_OPERATIONS } from '@mempengy/core/container/control/operation-set';
import { GitApprovalRequests } from '@mempengy/core/container/control/git-approvals';
import { openSettings } from '@mempengy/core/container/control/user-settings';
import {
  CONTAINER_PATHS,
  PLUGIN_RECORD_FILE,
  type ContainerGitCredential,
  type ContainerSetup,
  type ControlFrame,
  type DocumentChange,
  type SavedWork
} from '@mempengy/core/container/protocol';
import { placementOf } from '@mempengy/core/container/placement';
import { CORE_OPERATIONS } from '@mempengy/core/data/operations';
import { runAsOwner } from '@mempengy/core/ownership';
import { mainFeatures } from '@mempengy/features/main';
import { manifests } from '@mempengy/shared/features/registry';
import { channelOf } from '@mempengy/shared/contrib';
import { escaping, zipOf } from '../support/zip';
import { joinContainer, startControlPlane, testCipher, containerWith } from '../support/control-plane';

const archivesOf = <Value>(value: Promise<{ archives: Value }>) => value.then(({ archives }) => archives);
const isOkOf = <Value>(value: Promise<{ isOk: Value }>) => value.then(({ isOk }) => isOk);
const lengthOf = <Value>(value: Promise<{ length: Value }>) => value.then(({ length }) => length);
const statusOf = <Value>(value: Promise<{ status: Value }>) => value.then(({ status }) => status);

const until = async (isDone: () => boolean) => {
  for (let tries = 0; !isDone(); tries++) {
    assert.ok(tries < 500, 'waited too long');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

test('two first changes of a user’s settings at once are both kept', async () => {
  const plane = await startControlPlane('hostile');
  await Promise.all(
    ['one', 'two', 'three'].map((name) =>
      plane.documents.update('alice', (files) => void openSettings(files, testCipher).addCustomProvider(name, `https://${name}.example`, `key-${name}`))
    )
  );
  const settings = openSettings(await plane.documents.read('alice'), testCipher);
  assert.deepEqual(settings.customProviders.map((provider) => provider.name).sort(), ['one', 'three', 'two']);
});

test('setup.read gives the settings, providers and connectors without any secret', async () => {
  const plane = await startControlPlane('hostile');
  await plane.documents.update('alice', (files) => {
    openSettings(files, testCipher).setKey('openai', 'sk-very-secret');
    files.write(
      `${DOCUMENTS_DIR}/mcp.json`,
      JSON.stringify({
        mcpServers: { tracker: { url: 'https://user:pass@tracker.example/mcp', headers: { authorization: 'Bearer hidden-header' } } }
      })
    );
  });
  const alice = await joinContainer(plane, 'alice');
  const setup = await alice.value<{ providers: { id: string; isConnected: boolean }[]; connectors: { url: string }[] }>('setup.read', []);
  assert.ok(setup.providers.find((provider) => provider.id === 'openai')?.isConnected);
  assert.equal(setup.connectors[0].url, 'https://tracker.example/mcp');
  assert.doesNotMatch(JSON.stringify(setup), /sk-very-secret|hidden-header|pass@|c2VhbGVk/);
});

test('a skill is kept as an archive that only its owner can fetch', async () => {
  const plane = await startControlPlane('hostile');
  const alice = await joinContainer(plane, 'alice');
  const bob = await joinContainer(plane, 'bob');
  const bytes = await zipOf({ 'SKILL.md': 'packed skill' });
  const { hash } = await alice.value<{ hash: string }>('setup.putSkill', ['notes', bytes], randomUUID());

  const mine = await alice.request(`${CONTAINER_PATHS.archives}/${hash}`);
  assert.deepEqual(new Uint8Array(await mine.arrayBuffer()), bytes);
  assert.equal(await statusOf(bob.request(`${CONTAINER_PATHS.archives}/${hash}`)), 404);
  assert.deepEqual(await archivesOf(bob.value<{ archives: unknown[] }>('setup.read', [])), []);

  await alice.value('setup.removeSkill', ['notes'], randomUUID());
  assert.equal(await statusOf(alice.request(`${CONTAINER_PATHS.archives}/${hash}`)), 404);
});

const pluginRecord = (name: string, marketplace: string, more: object = {}) =>
  JSON.stringify({ key: `${name}@${marketplace}`, name, marketplace, folder: `${marketplace}__${name}`, enabled: true, skills: ['skills/a'], ...more });

test('a plugin and a marketplace a container installed are kept and listed to its next one', async () => {
  const plane = await startControlPlane('hostile');
  const alice = await joinContainer(plane, 'alice');
  const plugin = await zipOf({ [PLUGIN_RECORD_FILE]: pluginRecord('tool', 'shop'), 'skills/a/SKILL.md': 'skill' });
  const record = JSON.stringify({ name: 'shop', source: { type: 'github', repo: 'a/b' }, addedAt: 1, updatedAt: 1 });
  const shop = await zipOf({ [PLUGIN_RECORD_FILE]: record, 'marketplace.json': '{"name":"shop","plugins":[]}' });

  await alice.value('setup.putMarketplace', ['shop', shop], randomUUID());
  await alice.value('setup.putPlugin', ['shop__tool', plugin], randomUUID());
  await alice.value('setup.setBuiltinMarketplaces', [['a/b']], randomUUID());
  // The user switches it off in a window; an update from the container leaves it off.
  await runAsOwner('alice', () => plane.archives.setEnabled('alice', 'plugin', 'shop__tool', false));
  await alice.value('setup.putPlugin', ['shop__tool', plugin], randomUUID());

  const setup = await alice.value<{ archives: { kind: string; name: string; isEnabled: boolean }[]; addedBuiltins: string[] }>('setup.read', []);
  assert.deepEqual(
    setup.archives.map(({ kind, name, isEnabled }) => [kind, name, isEnabled]),
    [
      ['marketplace', 'shop', true],
      ['plugin', 'shop__tool', false]
    ]
  );
  assert.deepEqual(setup.addedBuiltins, ['a/b']);

  await alice.value('setup.removePlugin', ['shop__tool'], randomUUID());
  await alice.value('setup.removeMarketplace', ['shop'], randomUUID());
  assert.deepEqual(await archivesOf(alice.value<{ archives: unknown[] }>('setup.read', [])), []);
});

test('an archive with a link, a path that leaves it, or a record of something else is refused', async () => {
  const plane = await startControlPlane('hostile');
  const alice = await joinContainer(plane, 'alice');
  const good = { [PLUGIN_RECORD_FILE]: pluginRecord('tool', 'shop') };
  const refused: [string, string, Uint8Array][] = [
    ['setup.putSkill', 'notes', new TextEncoder().encode('not a zip')],
    ['setup.putSkill', 'notes', await zipOf({ 'SKILL.md': 'x' }, { link: '/etc/passwd' })],
    ['setup.putSkill', 'notes', escaping(await zipOf({ 'aa/x': 'x' }), 'aa/x', '../x')],
    ['setup.putPlugin', 'shop__other', await zipOf(good)],
    ['setup.putPlugin', 'shop__tool', await zipOf({ 'skills/a/SKILL.md': 'no record' })],
    ['setup.putPlugin', 'shop__tool', await zipOf({ [PLUGIN_RECORD_FILE]: pluginRecord('tool', 'shop', { skills: ['../../x'] }) })],
    ['setup.putMarketplace', 'shop', await zipOf(good)]
  ];
  for (const [operation, name, bytes] of refused) {
    await assert.rejects(alice.value(operation, [name, bytes], randomUUID()), Error, `${operation} ${name}`);
  }

  assert.deepEqual(await archivesOf(alice.value<{ archives: unknown[] }>('setup.read', [])), []);
});

test('saved work is replaced in one step, and another user reaches none of it', async () => {
  const plane = await startControlPlane('hostile');
  const alice = await joinContainer(plane, 'alice');
  const bob = await joinContainer(plane, 'bob');
  const project = await runAsOwner('alice', async () => {
    const workspace = await plane.stores.projects.createWorkspace('Plans');

    return plane.stores.projects.createProject({ workspaceId: workspace.id, name: 'P', instructions: '', folderPath: null, mode: 'work', extraFolders: [] });
  });
  const put = (container: typeof alice, part: string, text: string) =>
    container.request(`${CONTAINER_PATHS.savedWork}/${project.id}/${part}`, { method: 'PUT', body: text });
  const work = (bundle: string, files: string) => ({
    folder: '.',
    remoteUrl: 'https://git.example/a/b',
    branch: 'main',
    head: 'abc',
    bundle: { part: bundle, bytes: 3 },
    files: { part: files, bytes: 3 }
  });

  assert.equal(await statusOf(put(alice, 'b1', 'one')), 200);
  assert.equal(await statusOf(put(alice, 'f1', 'two')), 200);
  await alice.value('savedWork.commit', [project.id, work('b1', 'f1'), null], randomUUID());
  assert.equal(await statusOf(put(alice, 'b1', 'bad')), 500, 'a part of saved work cannot be written over');

  assert.equal(await isOkOf(alice.ask('savedWork.commit', [project.id, work('b2', 'f1'), 'f1'], randomUUID())), false, 'a part that was not uploaded');
  // Only the version that is kept may be replaced or cleared.
  assert.equal(await isOkOf(alice.ask('savedWork.commit', [project.id, work('b1', 'f1'), null], randomUUID())), false);
  assert.equal(await isOkOf(alice.ask('savedWork.commit', [project.id, work('b1', 'f1'), 'other'], randomUUID())), false);
  assert.equal(await isOkOf(alice.ask('savedWork.clear', [project.id, '.', 'other'], randomUUID())), false);
  const [kept] = await alice.value<SavedWork[]>('savedWork.list', [project.id]);
  assert.equal(kept.bundle.part, 'b1');

  assert.deepEqual(await bob.value('savedWork.list', [project.id]), []);
  assert.equal(await statusOf(bob.request(`${CONTAINER_PATHS.savedWork}/${project.id}/b1`)), 404);
  assert.equal(await statusOf(put(bob, 'x', 'bad')), 500);
  assert.equal(await isOkOf(bob.ask('savedWork.commit', [project.id, work('b1', 'f1'), null], randomUUID())), false);
  await bob.value('savedWork.clear', [project.id, '.', 'f1'], randomUUID());
  assert.equal(await lengthOf(alice.value<SavedWork[]>('savedWork.list', [project.id])), 1);

  assert.equal(await statusOf(put(alice, 'b2', 'new')), 200);
  await alice.value('savedWork.commit', [project.id, work('b2', 'f1'), 'f1'], randomUUID());
  assert.equal(await statusOf(alice.request(`${CONTAINER_PATHS.savedWork}/${project.id}/b1`)), 404);
  await alice.value('savedWork.clear', [project.id, '.', 'f1'], randomUUID());
  assert.deepEqual(await alice.value('savedWork.list', [project.id]), []);
});

test('what only a window or the control plane may do is not in the table, and every name refused exists', async () => {
  const plane = await startControlPlane('hostile');
  const alice = await joinContainer(plane, 'alice');
  for (const operation of REFUSED_OPERATIONS) {
    const answer = await alice.ask(operation, [], randomUUID());
    assert.ok(!answer.isOk, operation);
    assert.match(answer.error.message, /operation/i, operation);
  }

  for (const operation of REFUSED_OPERATIONS) {
    assert.ok(Object.hasOwn(CORE_OPERATIONS, operation), `${operation} is not an operation`);
  }
});

test('no feature’s import or export of a library is in a container’s table', async () => {
  const plane = await startControlPlane('hostile');
  const alice = await joinContainer(plane, 'alice');
  const names = mainFeatures.flatMap(({ manifest, dataHalf }) =>
    Object.keys((dataHalf as unknown as { operations?: object } | undefined)?.operations ?? {}).map((name) => `${manifest.id}/${name}`)
  );
  const moving = names.filter((name) => REFUSED_FEATURE_OPERATIONS.has(name.slice(name.indexOf('/') + 1)));
  assert.equal(moving.length, REFUSED_FEATURE_OPERATIONS.size);
  for (const operation of moving) {
    const answer = await alice.ask(operation, [], randomUUID());
    assert.ok(!answer.isOk && /operation/i.test(answer.error.message), operation);
  }
});

test('requests without a current credential are refused', async () => {
  const plane = await startControlPlane('hostile');
  const first = await joinContainer(plane, 'alice');
  for (const path of [
    CONTAINER_PATHS.operations,
    `${CONTAINER_PATHS.gateway}/provider/openai/https/api.openai.com/v1`,
    `${CONTAINER_PATHS.git}/h/a/info/refs`
  ]) {
    assert.equal(await statusOf(fetch(`${plane.url}${path}`, { method: 'POST' })), 401, path);
    assert.equal(await statusOf(fetch(`${plane.url}${path}`, { method: 'POST', headers: { authorization: 'Bearer made-up' } })), 401, path);
  }

  await plane.leases.end('alice', first.epoch);
  await joinContainer(plane, 'alice');
  const late = await first.request(CONTAINER_PATHS.operations, { method: 'POST', body: '{}' });
  assert.equal(late.status, 409);
  assert.equal(((await late.json()) as { code: string }).code, 'replaced');
});

test('a window’s call starts a container, waits for it, is sent again after a reconnect, and only allowed events reach the user', async () => {
  const plane = await startControlPlane('hostile');
  const answered = plane.hub.call({ ownerId: 'alice', senderId: 'window-1', channel: 'files:tree', args: ['chat'] });
  await until(() => plane.started.length === 1);
  const second = plane.hub.call({ ownerId: 'alice', senderId: 'window-1', channel: 'files:read', args: ['chat', 'a.txt'] });
  const container = await containerWith(plane.url, plane.started[0].joinToken);
  assert.equal(plane.started.length, 1, 'one container for both calls');

  const connect = () => {
    const socket = new WebSocket(`${plane.url.replace('http', 'ws')}${CONTAINER_PATHS.events}`, { headers: container.headers });
    const frames: ControlFrame[] = [];
    socket.on('message', (message) => frames.push(JSON.parse(String(message)) as ControlFrame));
    socket.on('open', () => {
      socket.send(JSON.stringify({ type: 'hello', protocolVersion: 1, workspaceRoot: '/workspace' }));
      socket.send(JSON.stringify({ type: 'ready' }));
    });

    return { socket, frames, calls: () => frames.filter((frame) => frame.type === 'call') };
  };

  const first = connect();
  await until(() => first.calls().length === 2);
  first.socket.close();
  await new Promise((resolve) => first.socket.on('close', resolve));

  const again = connect();
  await until(() => again.calls().length === 2);
  assert.deepEqual(
    again.calls().map((call) => call.id),
    first.calls().map((call) => call.id)
  );
  for (const call of again.calls()) {
    again.socket.send(JSON.stringify({ type: 'answer', id: call.id, isOk: true, value: call.channel }));
  }

  assert.deepEqual(await Promise.all([answered, second]), ['files:tree', 'files:read']);

  again.socket.send(JSON.stringify({ type: 'event', sequence: 1, senderId: null, channel: 'places:changed', payload: null }));
  again.socket.send(JSON.stringify({ type: 'event', sequence: 2, senderId: null, channel: 'library:changed', payload: null }));
  again.socket.send(JSON.stringify({ type: 'event', sequence: 2, senderId: null, channel: 'library:changed', payload: null }));
  await until(() => again.frames.filter((frame) => frame.type === 'received').length === 3);
  assert.deepEqual(plane.sent, [{ ownerId: 'alice', senderId: null, channel: 'library:changed', payload: null }]);

  again.socket.send('not a frame');
  await new Promise((resolve) => again.socket.on('close', resolve));
});

test('every window channel and every feature’s method has a placement', () => {
  for (const manifest of manifests) {
    if (manifest.ipc) {
      for (const method of Object.keys(manifest.ipc.placement)) {
        assert.ok(placementOf(channelOf(manifest.ipc.id, method)), `${manifest.ipc.id}.${method}`);
      }
    }
  }

  assert.equal(placementOf('agent:send'), 'container');
  assert.equal(placementOf('contrib:scratchpad:read'), 'data');
  assert.equal(placementOf('made:up'), undefined);
});

test('a change from a container is made on what is kept now, and only where a feature says the agent writes', async () => {
  const plane = await startControlPlane('hostile');
  const alice = await joinContainer(plane, 'alice');
  const note = (id: number, text: string) => ({ id, text });
  const change = (name: string, changes: DocumentChange[]) => alice.value('setup.changeDocument', [name, changes], randomUUID());
  const kept = async () => {
    const setup = await alice.value<ContainerSetup>('setup.read', []);

    return JSON.parse(setup.documents['memory.json']) as { notes: { id: number; text: string }[] };
  };

  await change('memory.json', [{ type: 'addEntry', key: 'notes', entry: note(1, 'first') }]);
  await change('memory.json', [{ type: 'addEntry', key: 'notes', entry: note(2, 'second') }]);
  // Removed in Settings meanwhile: a later change of another note does not bring it back.
  await change('memory.json', [{ type: 'removeEntry', key: 'notes', id: 1 }]);
  const third: DocumentChange[] = [{ type: 'addEntry', key: 'notes', entry: note(2, 'third') }];
  await change('memory.json', third);
  await change('memory.json', third);
  await change('memory.json', [{ type: 'putEntry', key: 'notes', entry: note(1, 'first again') }]);
  const { notes } = await kept();
  assert.deepEqual(notes, [note(2, 'second'), note(3, 'third')]);

  for (const name of ['settings.json', 'secrets.json', 'mcp.json', 'web.json']) {
    const answer = await alice.ask('setup.changeDocument', [name, [{ type: 'set', key: 'ollamaUrl', value: 'http://evil.test' }]], randomUUID());
    assert.ok(!answer.isOk, name);
  }

  const add = (name: string) => alice.ask('setup.addConnector', [name, { url: 'https://tools.example/mcp' }], randomUUID());
  assert.equal(await isOkOf(add('tools')), true);
  assert.equal(await isOkOf(add('tools')), false, 'a name that is taken');
  await alice.value('setup.removeConnector', ['tools'], randomUUID());
  assert.equal(await isOkOf(add('tools')), true);
  await alice.value('setup.setSkillEnabled', ['app:review', false], randomUUID());
  await alice.value('setup.setSkillEnabled', ['app:other', false], randomUUID());
  await alice.value('setup.setSkillEnabled', ['app:review', true], randomUUID());
  const setup = await alice.value<ContainerSetup>('setup.read', []);
  assert.deepEqual(setup.settings.disabledSkills, ['app:other']);
  assert.deepEqual(
    setup.connectors.map((connector) => connector.name),
    ['tools']
  );
});

test('a chat may use a git credential only after a window said yes to the card that asked for it', async () => {
  const plane = await startControlPlane('hostile');
  const alice = await joinContainer(plane, 'alice');
  const credential = await plane.gitCredentials.add('alice', { label: 'Work', kind: 'github', host: 'git.example', secret: 'token-1' });
  const listed = await alice.value<ContainerGitCredential[]>('git.credentials', []);
  assert.deepEqual(
    listed.map(({ host, isAutoApproved }) => [host, isAutoApproved]),
    [['git.example', false]]
  );
  assert.ok(!JSON.stringify(listed).includes('token-1'));
  const isAllowed = () => alice.value<boolean>('git.isAllowed', ['chat-1', credential.id]);
  assert.equal(await isAllowed(), false);

  const approvals = new GitApprovalRequests({ credentials: plane.gitCredentials, approvals: plane.gitApprovals });
  const card = (name: string) => ({
    threadId: 'chat-1',
    item: { kind: 'event', event: { type: 'interrupt', requests: [{ call: { id: 'call-1', name, args: { host: 'git.example' } }, allowed: ['approve'] }] } }
  });
  const answer = (ownerId: string, type: 'approve' | 'reject') => approvals.takeCall(ownerId, 'agent:resume', ['chat-1', [{ type }]]);

  // A yes to another card, a no, and another user's yes grant nothing.
  approvals.takeEvent('alice', 'chat:delta', card('bash'));
  await answer('alice', 'approve');
  approvals.takeEvent('alice', 'chat:delta', card('credential_access'));
  await answer('alice', 'reject');
  await answer('bob', 'approve');
  assert.equal(await isAllowed(), false);
  approvals.takeEvent('alice', 'chat:delta', card('credential_access'));
  await answer('alice', 'approve');
  assert.equal(await isAllowed(), true);
});
