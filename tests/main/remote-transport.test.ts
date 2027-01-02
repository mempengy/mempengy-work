import { it } from 'node:test';
import assert from 'node:assert/strict';
import { storageRegistry } from '@mempengy/core/storage';
import { EventHub } from '@mempengy/core/platform';
import { isRetryableChannel, RemoteTransport } from '@mempengy/core/remote/transport';
import { createServer } from 'node:http';
import { startHttpServer } from '@mempengy/server/http-server';
import { RemoteManager } from '@mempengy/core/remote/manager';
import { RemoteHosts } from '@mempengy/core/remote/hosts';
import { SecretStore } from '@mempengy/core/settings/secrets';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

it('routes requests, binary arguments and events independently for two remote servers', async () => {
  const eventsOne = new EventHub();
  const eventsTwo = new EventHub();
  const createServer = (events: EventHub, token: string, name: string) =>
    startHttpServer({
      token,
      events,
      blobs: storageRegistry.createLazyBlobStore('memory:'),
      handlers: {
        'test:echo': (_sender, value) => ({ name, value }),
        'artifacts:getBytes': () => new Uint8Array([1, 2, 3]),
        'test:bytes': (_sender, value) => Array.from(value as Uint8Array)
      }
    });
  const first = await createServer(eventsOne, 'one', 'first');
  const second = await createServer(eventsTwo, 'two', 'second');
  const transportOne = new RemoteTransport(first.url, () => 'one');
  const transportTwo = new RemoteTransport(second.url, () => 'two');
  try {
    await Promise.all([transportOne.connect(), transportTwo.connect()]);
    const received: string[] = [];
    transportOne.on('library:changed', () => received.push('first'));
    transportTwo.on('library:changed', () => received.push('second'));
    eventsOne.broadcast('library:changed', null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(received, ['first']);
    assert.deepEqual(await transportOne.invoke('test:echo', 'hello'), { name: 'first', value: 'hello' });
    assert.deepEqual(await transportTwo.invoke('test:echo', 'hello'), { name: 'second', value: 'hello' });
    assert.deepEqual(await transportOne.invoke('test:bytes', new Uint8Array([9, 8])), [9, 8]);
    assert.deepEqual(await transportOne.invoke('artifacts:getBytes'), new Uint8Array([1, 2, 3]));
    const expired = new RemoteTransport(
      first.url,
      () => 'expired',
      (status) => received.push(status)
    );
    try {
      await assert.rejects(expired.connect());
      assert.ok(received.includes('sign-in-required'));
      assert.deepEqual(await transportTwo.invoke('test:echo', 'still connected'), { name: 'second', value: 'still connected' });
    } finally {
      expired.close();
    }
  } finally {
    transportOne.close();
    transportTwo.close();
    await Promise.all([first.close(), second.close()]);
  }
});

it('keeps credentials in the main process while forwarding host-scoped events', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-remote-manager-'));
  const events = new EventHub();
  const server = await startHttpServer({
    token: 'private-credential',
    events,
    blobs: storageRegistry.createLazyBlobStore('memory:'),
    handlers: {
      'chat:attach': () => [],
      'workspaces:list': () => ({ workspaces: [{ id: 'w', name: 'Work', createdAt: 1 }], projects: [] }),
      'threads:list': () => []
    }
  });
  const cipher = {
    available: () => true,
    encrypt: (value: string) => Buffer.from(value).toString('base64'),
    decrypt: (value: string) => Buffer.from(value, 'base64').toString()
  };
  const hosts = new RemoteHosts(join(dir, 'hosts.json'), new SecretStore(join(dir, 'secrets.json'), cipher));
  const place = hosts.add(server.url, { name: 'Cloud', auth: 'token', mode: 'server', version: '1', capabilities: [] }, 'private-credential');
  const received: string[] = [];
  const manager = new RemoteManager(
    hosts,
    (id, channel) => received.push(`${id}:${channel}`),
    () => undefined
  );
  try {
    assert.doesNotMatch(JSON.stringify(manager.list()), /private-credential/);
    const libraries = await manager.libraries();
    assert.equal(libraries[0].placeId, place.id);
    assert.ok('tree' in libraries[0] && libraries[0].tree.workspaces[0].id.startsWith('pengy-place:'));
    await manager.invoke(place.id, 'chat:attach', []);
    events.broadcast('library:changed', null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(received, [`${place.id}:library:changed`]);
    await manager.remove(place.id);
    assert.deepEqual(manager.list(), []);
  } finally {
    manager.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('ensureSession connects before it attaches to chats, so a sign-in on the cloud has a session', async () => {
  const attached: string[] = [];
  const server = await startHttpServer({
    token: 'token',
    events: new EventHub(),
    blobs: storageRegistry.createLazyBlobStore('memory:'),
    handlers: {
      'chat:attach': () => {
        attached.push('attached');

        return [{ threadId: 'chat', status: 'idle' }];
      }
    }
  });
  const transport = new RemoteTransport(server.url, () => 'token');
  try {
    assert.deepEqual(await transport.ensureSession(), [{ threadId: 'chat', status: 'idle' }]);
    assert.deepEqual(attached, ['attached']);
  } finally {
    transport.close();
    await server.close();
  }
});

it('refreshes the saved capabilities when asked, so a server that turned BYOK off stops offering it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-remote-capabilities-'));
  const server = await startHttpServer({
    token: 'private-credential',
    events: new EventHub(),
    blobs: storageRegistry.createLazyBlobStore('memory:'),
    handlers: { 'chat:attach': () => [], 'workspaces:list': () => ({ workspaces: [], projects: [] }), 'threads:list': () => [] }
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
  try {
    const discover = async () => ({ name: 'Cloud', auth: 'token' as const, mode: 'server' as const, version: '1', capabilities: ['byokHttp' as const] });
    assert.equal(await manager.refreshCapabilities(place.id, discover), true);
    assert.deepEqual(manager.list()[0].capabilities, ['byokHttp']);
    assert.equal(await manager.refreshCapabilities(place.id, discover), false);
    assert.equal(await manager.refreshCapabilities(place.id, () => Promise.reject(new Error('down'))), false);
    assert.deepEqual(manager.list()[0].capabilities, ['byokHttp']);
  } finally {
    manager.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('retries transient 503 responses for read channels but not mutating channels', async () => {
  assert.equal(isRetryableChannel('threads:list'), true);
  assert.equal(isRetryableChannel('plugins:state'), true);
  assert.equal(isRetryableChannel('chat:submit'), false);
  assert.equal(isRetryableChannel('threads:delete'), false);

  const hits = new Map<string, number>();
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { channel: string };
      const count = (hits.get(payload.channel) ?? 0) + 1;
      hits.set(payload.channel, count);
      if (count === 1) {
        response.writeHead(503, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'restarting' }));

        return;
      }

      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, result: { recovered: true } }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const transport = new RemoteTransport(`http://127.0.0.1:${address.port}`, () => 'token').configure({ retryDelaysMs: [10, 20] });
  try {
    assert.deepEqual(await transport.invoke('threads:list'), { recovered: true });
    assert.equal(hits.get('threads:list'), 2);
    await assert.rejects(transport.invoke('chat:submit'), /503/);
    assert.equal(hits.get('chat:submit'), 1);
  } finally {
    transport.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
