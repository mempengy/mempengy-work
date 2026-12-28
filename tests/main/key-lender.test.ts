import { it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storageRegistry } from '@mempengy/core/storage';
import { EventHub } from '@mempengy/core/platform';
import { RemoteTransport } from '@mempengy/core/remote/transport';
import { startHttpServer } from '@mempengy/server/http-server';
import { KeyLender, type LocalKey } from '@mempengy/core/remote/key-lender';
import { RemoteManager } from '@mempengy/core/remote/manager';
import { RemoteHosts } from '@mempengy/core/remote/hosts';
import { SecretStore } from '@mempengy/core/settings/secrets';
import { encodePlaceId } from '@mempengy/shared/place-id';

const LOCAL_KEY: LocalKey = { key: 'local-secret', kind: 'apiKey' };

function createLender(options: { localKey?: LocalKey; lendError?: Error } = {}) {
  const calls: string[] = [];
  const lender = new KeyLender(
    async (placeId, key, providerId, kind) => {
      calls.push(`lend ${placeId} ${providerId} ${kind} ${key}`);
      if (options.lendError) {
        throw options.lendError;
      }
    },
    async (placeId, model) => {
      calls.push(`select ${placeId} ${model}`);
    },
    () => ('localKey' in options ? options.localKey : LOCAL_KEY)
  );

  return { lender, calls };
}

it('lends a key again, and selects the model again, only for a cloud the person lent to', async () => {
  const { lender, calls } = createLender();
  await lender.refresh('cloud');
  assert.deepEqual(calls, []);

  lender.noteLent('cloud', 'openai');
  lender.noteSelection('cloud', 'desktop-openai:gpt-5');
  await lender.refresh('cloud');
  assert.deepEqual(calls, ['lend cloud openai apiKey local-secret', 'select cloud desktop-openai:gpt-5']);
});

it('forgets a model the person replaced with one that is not lent, and forgets a cloud that was removed', async () => {
  const { lender, calls } = createLender();
  lender.noteLent('cloud', 'openai');
  lender.noteSelection('cloud', 'desktop-openai:gpt-5');
  lender.noteSelection('cloud', 'server-model');
  await lender.refresh('cloud');
  assert.deepEqual(calls, ['lend cloud openai apiKey local-secret']);

  lender.forget('cloud');
  await lender.refresh('cloud');
  assert.equal(calls.length, 1);
});

it('never throws, so a message still goes out when the key cannot be lent', async () => {
  const unreachable = createLender({ lendError: new Error('Can’t reach the cloud') });
  unreachable.lender.noteLent('cloud', 'openai');
  await unreachable.lender.refresh('cloud');

  const noLocalKey = createLender({ localKey: undefined });
  noLocalKey.lender.noteLent('cloud', 'openai');
  await noLocalKey.lender.refresh('cloud');
  assert.deepEqual(noLocalKey.calls, []);
});

it('shares one refresh between messages sent at the same time', async () => {
  const { lender, calls } = createLender();
  lender.noteLent('cloud', 'openai');
  await Promise.all([lender.refresh('cloud'), lender.refresh('cloud'), lender.refresh('cloud')]);
  assert.equal(calls.length, 1);
  await lender.refresh('cloud');
  assert.equal(calls.length, 2);
});

it('lends the key again before a message that needs the model, and not before other calls', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-key-lender-'));
  const received: string[] = [];
  const server = await startHttpServer({
    token: 'private-credential',
    events: new EventHub(),
    blobs: storageRegistry.createLazyBlobStore('memory:'),
    handlers: {
      'chat:attach': () => [],
      'agent:send': (_sender, threadId) => {
        received.push(`send ${String(threadId)}`);
      },
      'settings:update': (_sender, patch) => {
        received.push(`select ${(patch as { activeModel: string }).activeModel}`);
      },
      'threads:list': () => []
    }
  });
  const cipher = {
    available: () => true,
    encrypt: (value: string) => Buffer.from(value).toString('base64'),
    decrypt: (value: string) => Buffer.from(value, 'base64').toString()
  };
  const hosts = new RemoteHosts(join(dir, 'hosts.json'), new SecretStore(join(dir, 'secrets.json'), cipher));
  const place = hosts.add(server.url, { name: 'Cloud', auth: 'token', mode: 'server', version: '1', capabilities: ['byok', 'byokHttp'] }, 'private-credential');
  const manager = new RemoteManager(
    hosts,
    () => undefined,
    () => undefined
  );
  manager.setLocalKeys((providerId) => (providerId === 'openai' ? LOCAL_KEY : undefined));
  const lent = mock.method(RemoteTransport.prototype, 'shareKey', async (key: string, providerId?: string) => {
    received.push(`lend ${providerId}:${key}`);
  });
  try {
    const threadId = encodePlaceId({ placeId: place.id, id: 'chat-1' });
    await manager.invokeScoped(place.id, 'agent:send', [threadId, 'hello']);
    assert.deepEqual(received, ['send chat-1'], 'nothing is lent before the person lent a key');

    await manager.shareKey(place.id, 'first-key', 'openai');
    await manager.invokeScoped(place.id, 'settings:update', [{ activeModel: 'desktop-openai:gpt-5' }]);
    assert.equal(lent.mock.callCount(), 1, 'choosing a model does not lend again');

    received.length = 0;
    await manager.invokeScoped(place.id, 'agent:send', [threadId, 'hello again']);
    assert.deepEqual(received, ['lend openai:local-secret', 'select desktop-openai:gpt-5', 'send chat-1']);

    await manager.relendKey(place.id);
    assert.equal(lent.mock.callCount(), 3, 'a connection that comes back lends again');
  } finally {
    mock.restoreAll();
    manager.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
