// Stateless OAuth sign-ins (`OAuthPendingStates`): connector OAuth callbacks and provider device-code flows survive replica restarts
// because their pending state lives in the database, not in one server's memory.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openAppDatabase } from '@mempengy/core/domains';
import { OAuthPendingStates } from '@mempengy/core/container/control/oauth-states';
import { UserDocuments } from '@mempengy/core/container/control/documents';
import { openSettingsFromRows } from '@mempengy/core/container/control/user-settings';
import { storageRegistry } from '@mempengy/core/storage';
import type { Cipher } from '@mempengy/core/settings';
import type { ModelProvider } from '@mempengy/core/agent/providers/types';

const cipher: Cipher = {
  available: () => true,
  encrypt: (plain) => `sealed:${Buffer.from(plain, 'utf8').toString('base64')}`,
  decrypt: (text) => Buffer.from(text.slice('sealed:'.length), 'base64').toString('utf8')
};

const testProvider: ModelProvider = {
  meta: {
    id: 'test-device',
    label: 'Test Device',
    mark: 'T',
    supportsToolResultImages: false,
    isShareable: false,
    supportsUsageLimits: false,
    auth: [{ kind: 'deviceCode' }]
  },
  deviceCodeFlow: {
    deviceAuthorizationUrl: 'https://auth.example/device',
    tokenUrl: 'https://auth.example/token',
    clientId: 'client-123'
  },
  createChatModel: () => {
    throw new Error('unused');
  },
  listModels: async () => [],
  supportsModality: () => false,
  getContextWindow: () => 8192,
  getUsageLimits: async () => null
};

test('a provider device-code sign-in started on one replica is polled and completed by another replica', async () => {
  const backend = await storageRegistry.openDatabase(undefined, { defaultPath: ':memory:' });
  const appDb = await openAppDatabase(backend);
  const documents = new UserDocuments(appDb, cipher);
  const pushed: { ownerId: string; channel: string; payload: unknown }[] = [];
  let now = 1_000_000;
  let pollCount = 0;

  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url === 'https://auth.example/device') {
      return new Response(
        JSON.stringify({
          device_code: 'dev-code-1',
          user_code: 'ABCD-1234',
          verification_uri: 'https://auth.example/verify',
          expires_in: 600,
          interval: 5
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url === 'https://auth.example/token') {
      pollCount++;
      if (pollCount === 1) {
        return new Response(JSON.stringify({ error: 'authorization_pending' }), { status: 400, headers: { 'content-type': 'application/json' } });
      }

      return new Response(JSON.stringify({ access_token: 'tok-abc', refresh_token: 'ref-xyz', expires_in: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  const parts = {
    appDb,
    documents,
    cipher,
    fetch: fakeFetch,
    contributedProviders: [testProvider],
    sendToWindows: (ownerId: string, _senderId: string | null, channel: string, payload: unknown) => {
      pushed.push({ ownerId, channel, payload });
    },
    now: () => now
  };

  // Replica A starts the device-code flow, then goes away.
  const replicaA = new OAuthPendingStates(parts);
  const started = await replicaA.startProviderDeviceAuth('alice', 'test-device', testProvider.deviceCodeFlow!);
  assert.equal(started.status, 'pending');
  assert.equal(started.userCode, 'ABCD-1234');

  // Replica B (fresh instance, empty memory) polls on its sweep ticks.
  const replicaB = new OAuthPendingStates(parts);
  await replicaB.sweep();
  assert.equal(pollCount, 0, 'not due yet');

  now += 5_000;
  await replicaB.sweep();
  assert.equal(pollCount, 1, 'first poll returned authorization_pending');

  // Immediate re-sweep does not double-poll.
  await replicaB.sweep();
  assert.equal(pollCount, 1);

  now += 5_000;
  await replicaB.sweep();
  assert.equal(pollCount, 2, 'second poll authorized');

  const rows = await documents.rows('alice');
  const settings = openSettingsFromRows(rows, cipher, [testProvider]);
  const cred = settings.getCredential('test-device');
  assert.equal(cred?.kind === 'oauth' ? cred.accessToken : undefined, 'tok-abc');
  assert.ok(
    pushed.some(
      (event) => event.ownerId === 'alice' && event.channel === 'providers:authState' && (event.payload as { status: string }).status === 'authorized'
    )
  );

  await appDb.destroy();
});

test('cancelling a provider device-code sign-in on another replica stops polling and notifies windows', async () => {
  const backend = await storageRegistry.openDatabase(undefined, { defaultPath: ':memory:' });
  const appDb = await openAppDatabase(backend);
  const documents = new UserDocuments(appDb, cipher);
  const pushed: { ownerId: string; channel: string; payload: unknown }[] = [];
  let now = 2_000_000;
  let tokenPolls = 0;

  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url === 'https://auth.example/device') {
      return new Response(
        JSON.stringify({
          device_code: 'dev-code-2',
          user_code: 'WXYZ-9999',
          verification_uri: 'https://auth.example/verify',
          expires_in: 600,
          interval: 5
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    tokenPolls++;

    return new Response(JSON.stringify({ error: 'authorization_pending' }), { status: 400, headers: { 'content-type': 'application/json' } });
  };

  const parts = {
    appDb,
    documents,
    cipher,
    fetch: fakeFetch,
    contributedProviders: [testProvider],
    sendToWindows: (ownerId: string, _senderId: string | null, channel: string, payload: unknown) => {
      pushed.push({ ownerId, channel, payload });
    },
    now: () => now
  };

  const replicaA = new OAuthPendingStates(parts);
  await replicaA.startProviderDeviceAuth('alice', 'test-device', testProvider.deviceCodeFlow!);

  const replicaB = new OAuthPendingStates(parts);
  assert.equal(await replicaB.cancelProviderAuth('alice', 'test-device'), true);
  now += 10_000;
  await replicaA.sweep();
  assert.equal(tokenPolls, 0, 'cancelled flow is never polled');
  assert.ok(pushed.some((event) => (event.payload as { status: string }).status === 'idle'));

  await appDb.destroy();
});
