import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFeatureDatabases, createFeatureHost, type FeatureDatabases, type HostDeps } from '@mempengy/core/contrib-host/host';
import type { FeatureContext, MainFeature } from '@mempengy/core/contrib-host/types';
import { channelOf } from '@mempengy/shared/contrib';
import { ownerDirectory } from '@mempengy/core/owned-stores';
import { currentOwnerId, runAsOwner } from '@mempengy/core/ownership';
import { Settings } from '@mempengy/core/settings';
import { openFeatureDatabases } from '../support/db-fixture';

const cipher = { available: () => true, encrypt: (plain: string) => plain, decrypt: (sealed: string) => sealed };

const heardBy: string[] = [];

/** The deps of one user's host. The folders and the database connections are the process's, the settings and keys the user's own. */
function depsOf(dir: string, ownerId: string, databases: FeatureDatabases, withSecretStore = false): HostDeps {
  const settings = new Settings(ownerDirectory(join(dir, 'app'), ownerId), cipher);

  return {
    ownerId,
    databases,
    settingsDir: join(dir, 'config'),
    dataDir: join(dir, 'data'),
    cacheDir: join(dir, 'cache'),
    ...(withSecretStore ? { secretsOf: (id: string) => settings.featureSecrets(id) } : {}),
    chat: () => undefined,
    resourceIdOf: (id) => id,
    rootOf: () => null,
    spawnIsolated: () => {
      throw new Error('not used');
    },
    astGrep: async () => null,
    invalidateAgents: () => undefined,
    windowOfSender: () => undefined,
    runForChat: (threadId, work) => (threadId === 'alices-chat' ? runAsOwner('hub:alice', work) : work()),
    send: () => 0
  };
}

const temporaryDirectory = () => mkdtempSync(join(tmpdir(), 'pengy-tenancy-features-'));

const databasesIn = (dir: string) => createFeatureDatabases(openFeatureDatabases(join(dir, 'databases')));

/** A feature that keeps what it is given at set-up, as the real ones do. One host of it is made for each owner named. */
async function startHosts(owners: readonly string[], withSecretStore = false) {
  const dir = temporaryDirectory();
  const databases = databasesIn(dir);
  const started = [];
  for (const ownerId of owners) {
    let context!: FeatureContext;
    const feature = {
      manifest: { id: 'probe', name: 'Probe', capabilities: [] },
      setup: (given: FeatureContext) => {
        context = given;

        return { hooks: { onTurnEnd: () => void heardBy.push(currentOwnerId()), notes: () => [currentOwnerId()] } };
      }
    } as unknown as MainFeature;
    const host = await createFeatureHost([feature], depsOf(dir, ownerId, databases, withSecretStore));
    started.push({ context, host });
  }

  return { dir, started };
}

for (const withSecretStore of [true, false]) {
  test(`a feature's keys are each user's own, ${withSecretStore ? 'in the secret store' : 'in memory'}`, async () => {
    const { started } = await startHosts(['hub:alice', 'hub:bob', 'local'], withSecretStore);
    const [alice, bob, local] = started.map(({ context }) => context);
    alice.secrets.set('apiKey', 'alice-key');
    assert.equal(bob.secrets.has('apiKey'), false);
    assert.equal(bob.secrets.get('apiKey'), undefined);
    bob.secrets.set('apiKey', 'bob-key');
    assert.equal(
      runAsOwner('hub:bob', () => alice.secrets.get('apiKey')),
      'alice-key',
      'bound to the owner, not looked up for whoever is acting'
    );
    assert.equal(local.secrets.has('apiKey'), false, 'the local user has none of theirs');
    alice.secrets.remove('apiKey');
    assert.equal(bob.secrets.get('apiKey'), 'bob-key', 'removing one user key leaves the other');
  });
}

test("a feature's cache folder is each user's own, and the local user keeps the folder it always had", async () => {
  const { dir, started } = await startHosts(['local', 'hub:alice', 'hub:bob']);
  const [local, alice, bob] = started.map(({ context }) => context.cacheDir());
  assert.equal(local, join(dir, 'cache', 'probe'));
  assert.notEqual(alice, bob);
  assert.ok(alice.startsWith(join(local, 'users')), 'under the feature folder, not beside another feature');
  assert.ok(existsSync(alice) && existsSync(bob));
  assert.equal(started[1].context.cacheDir(), alice, 'the same user gets the same folder each time');
});

test('a feature’s hooks run as the owner of its host, and are not told of another user’s chat', async () => {
  const { started } = await startHosts(['hub:alice', 'hub:bob']);
  const [[alice], [bob]] = started.map(({ host }) => host.hooks);
  assert.deepEqual(alice.notes!('alices-chat'), ['hub:alice']);
  assert.deepEqual(alice.notes!('a-chat-nobody-knows'), ['hub:alice']);
  assert.deepEqual(bob.notes!('alices-chat'), [], 'refused, so the hook did not run');
  heardBy.length = 0;
  alice.onTurnEnd!('alices-chat', 'done');
  bob.onTurnEnd!('alices-chat', 'done');
  assert.deepEqual(heardBy, ['hub:alice']);

  const [{ context: aliceContext }, { context: bobContext }] = started;
  assert.equal(
    aliceContext.runForChat('alices-chat', () => currentOwnerId()),
    'hub:alice'
  );
  assert.throws(() => bobContext.runForChat('alices-chat', () => 'ran'), /Chat not found/);
});

test('a call that names another user’s chat is refused before the feature’s handler runs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-tenancy-chats-'));
  const reached: string[] = [];
  const owners: Record<string, string> = { 'alices-chat': 'hub:alice', 'bobs-chat': 'hub:bob' };
  let context!: FeatureContext;
  const feature = {
    manifest: { id: 'probe', name: 'Probe', capabilities: [] },
    setup: (given: FeatureContext) => {
      context = given;

      return {
        ipc: {
          id: 'probe',
          handlers: {
            read: (threadId: unknown) => void reached.push(String(threadId)),
            peek: (threadId: unknown) => void reached.push(`peek ${threadId}`)
          },
          chats: { read: [0] }
        }
      };
    }
  } as unknown as MainFeature;
  const deps: HostDeps = {
    settingsDir: join(dir, 'config'),
    dataDir: join(dir, 'data'),
    openDatabase: openFeatureDatabases(join(dir, 'databases')),
    canSeeChat: (threadId) => owners[threadId] === currentOwnerId(),
    ownerId: 'hub:alice',
    chat: (id) => ({ id, mode: 'work', title: 'A chat' }),
    resourceIdOf: (id) => id,
    rootOf: () => null,
    spawnIsolated: () => {
      throw new Error('not used');
    },
    astGrep: async () => null,
    invalidateAgents: () => undefined,
    windowOfSender: () => undefined,
    send: () => 0
  };
  const startFor = async (ownerId: string) => {
    const host = await createFeatureHost([feature], { ...deps, ownerId });
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    host.registerIpc((channel, listener) => void handlers.set(channel, listener));
    const call = (method: string, ...args: unknown[]) => runAsOwner(ownerId, () => handlers.get(channelOf('probe', method))!(null, ...args));

    return { host, handlers, call, context };
  };

  const alice = await startFor('hub:alice');
  const bob = await startFor('hub:bob');

  alice.call('read', 'alices-chat');
  assert.throws(() => bob.call('read', 'alices-chat'), /Chat not found/);
  assert.throws(() => bob.call('read', 'no-such-chat'), /Chat not found/, 'a missing chat looks the same as someone else’s');
  assert.deepEqual(reached, ['alices-chat'], 'the handler ran for the owner only');
  bob.call('peek', 'alices-chat');
  assert.deepEqual(reached.at(-1), 'peek alices-chat', 'a method that does not list a chat argument is not checked: the contract test is what catches that');
  assert.throws(
    () => runAsOwner('hub:bob', () => alice.handlers.get(channelOf('probe', 'peek'))!(null, 'alices-chat')),
    /belongs to another user/,
    'a call routed to the wrong host is refused'
  );

  assert.equal(alice.context.isOwnChat('alices-chat'), true);
  assert.equal(bob.context.isOwnChat('alices-chat'), false);
  assert.equal(bob.context.chat('alices-chat'), undefined);
  assert.equal(alice.context.chat('alices-chat')?.id, 'alices-chat');
  assert.throws(() => bob.context.assertChat('alices-chat'), /Chat not found/);
  await alice.host.dispose();
  await bob.host.dispose();
});

test("a feature's settings and data folder are each user's own", async () => {
  const { dir, started } = await startHosts(['hub:alice', 'hub:bob', 'local']);
  const [alice, bob, local] = started.map(({ context }) => context);
  alice.settings.write({ enabled: true });
  assert.deepEqual(alice.settings.read({ enabled: false }), { enabled: true });
  assert.deepEqual(bob.settings.read({ enabled: false }), { enabled: false }, 'bob keeps the defaults');
  assert.deepEqual(local.settings.read({ enabled: false }), { enabled: false }, 'so does the local user');

  local.settings.write({ enabled: 'local' });
  assert.deepEqual(alice.settings.read({ enabled: false }), { enabled: true }, 'the local user’s write is not alice’s');

  assert.equal(local.dataDir(), join(dir, 'data', 'probe'));
  assert.notEqual(alice.dataDir(), bob.dataDir());
  assert.ok(alice.dataDir().startsWith(join(local.dataDir(), 'users')));
});
