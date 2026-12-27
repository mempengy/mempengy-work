import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFeatureHost, type HostDeps } from '@mempengy/core/contrib-host/host';
import type { FeatureContext, MainFeature } from '@mempengy/core/contrib-host/types';
import { Changed } from '@mempengy/core/changes';
import { scopeStoreToOwner } from '@mempengy/core/owned-stores';
import { currentOwnerId, runAsOwner } from '@mempengy/core/ownership';
import { Settings } from '@mempengy/core/settings';
import { openFeatureDatabases } from '../support/db-fixture';

const cipher = { available: () => true, encrypt: (plain: string) => plain, decrypt: (sealed: string) => sealed };

const heardBy: string[] = [];

/** A feature that keeps what it is given at set-up, as the real ones do. */
async function startHost(withSecretStore: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-tenancy-features-'));
  let context!: FeatureContext;
  const feature = {
    manifest: { id: 'probe', name: 'Probe', capabilities: [] },
    setup: (given: FeatureContext) => {
      context = given;

      return { ipc: [], hooks: { onTurnEnd: () => void heardBy.push(currentOwnerId()), notes: () => [currentOwnerId()] } };
    }
  } as unknown as MainFeature;
  const { store: settings } = scopeStoreToOwner(
    join(dir, 'app'),
    (own) => new Settings(own, cipher),
    () => new Changed()
  );
  const deps: HostDeps = {
    settingsDir: join(dir, 'config'),
    dataDir: join(dir, 'data'),
    cacheDir: join(dir, 'cache'),
    openDatabase: openFeatureDatabases(join(dir, 'databases')),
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
  const host = await createFeatureHost([feature], deps);

  return { context, dir, host };
}

for (const withSecretStore of [true, false]) {
  test(`a feature's keys are each user's own, ${withSecretStore ? 'in the secret store' : 'in memory'}`, async () => {
    const { context, host } = await startHost(withSecretStore);
    runAsOwner('hub:alice', () => context.secrets.set('apiKey', 'alice-key'));
    assert.equal(
      runAsOwner('hub:bob', () => context.secrets.has('apiKey')),
      false
    );
    assert.equal(
      runAsOwner('hub:bob', () => context.secrets.get('apiKey')),
      undefined
    );
    runAsOwner('hub:bob', () => context.secrets.set('apiKey', 'bob-key'));
    assert.equal(
      runAsOwner('hub:alice', () => context.secrets.get('apiKey')),
      'alice-key'
    );
    assert.equal(context.secrets.has('apiKey'), false, 'the local user has none of theirs');
    runAsOwner('hub:alice', () => context.secrets.remove('apiKey'));
    assert.equal(
      runAsOwner('hub:bob', () => context.secrets.get('apiKey')),
      'bob-key',
      'removing one user key leaves the other'
    );
    await host.dispose();
  });
}

test("a feature's cache folder is each user's own, and the local user keeps the folder it always had", async () => {
  const { context, dir, host } = await startHost(false);
  const local = context.cacheDir();
  const alice = runAsOwner('hub:alice', () => context.cacheDir());
  const bob = runAsOwner('hub:bob', () => context.cacheDir());
  assert.equal(local, join(dir, 'cache', 'probe'));
  assert.notEqual(alice, bob);
  assert.ok(alice.startsWith(join(local, 'users')), 'under the feature folder, not beside another feature');
  assert.ok(existsSync(alice) && existsSync(bob));
  assert.equal(
    runAsOwner('hub:alice', () => context.cacheDir()),
    alice,
    'the same user gets the same folder each time'
  );
  await host.dispose();
});

test('a feature’s hooks run as the owner of the chat they are about, whoever or nothing is asking', async () => {
  const { host } = await startHost(false);
  const [hooks] = host.hooks;
  assert.deepEqual(hooks.notes!('alices-chat'), ['hub:alice']);
  assert.deepEqual(
    runAsOwner('hub:bob', () => hooks.notes!('alices-chat')),
    ['hub:alice']
  );
  assert.deepEqual(hooks.notes!('another-chat'), ['local']);
  heardBy.length = 0;
  hooks.onTurnEnd!('alices-chat', 'done');
  assert.deepEqual(heardBy, ['hub:alice']);
  await host.dispose();
});
