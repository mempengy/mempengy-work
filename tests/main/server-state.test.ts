import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ServerAuth } from '@mempengy/server/auth';
import { PairingCodes } from '@mempengy/server/pairing';
import { BusEventHub, InMemoryEventBus, InMemoryKeyStore, InMemoryPairingStore, InMemorySessionStore } from '@mempengy/server/state';

describe('session store', () => {
  it('serves a session created through one ServerAuth to another that shares the store', async () => {
    const store = new InMemorySessionStore();
    const first = new ServerAuth('token', undefined, store);
    const second = new ServerAuth('token', undefined, store);
    const sessionId = await first.createSession();
    assert.equal(await second.hasSession(sessionId), true);
    await second.deleteSession(sessionId);
    assert.equal(await first.hasSession(sessionId), false);
  });

  it('deletes an expired record and reports the generation once', async () => {
    const store = new InMemorySessionStore();
    const expired: string[] = [];
    const auth = new ServerAuth('token', (generation) => expired.push(generation), store);
    await store.put('old', { expiresAt: Date.now() - 1, generation: 'g1' });
    assert.equal(await auth.hasSession('old'), false);
    assert.equal(await auth.hasSession('old'), false);
    assert.deepEqual(expired, ['g1']);
  });
});

describe('pairing store', () => {
  it('lets a code made through one PairingCodes be taken once through another', async () => {
    const store = new InMemoryPairingStore();
    const code = await new PairingCodes(Date.now, store).create();
    const other = new PairingCodes(Date.now, store);
    assert.equal(await other.consume(code), true);
    assert.equal(await other.consume(code), false);
  });

  it('refuses a new code at the limit and frees room as codes expire', async () => {
    const store = new InMemoryPairingStore();
    assert.equal(await store.add('a', { expiresAt: 100 }, { now: 0, limit: 1 }), true);
    assert.equal(await store.add('b', { expiresAt: 100 }, { now: 50, limit: 1 }), false);
    assert.equal(await store.add('b', { expiresAt: 300 }, { now: 100, limit: 1 }), true);
  });

  it('checks the PKCE verifier', async () => {
    const { createHash } = await import('node:crypto');
    const codes = new PairingCodes();
    const challenge = createHash('sha256').update('secret').digest('base64url');
    assert.equal(await codes.consume(await codes.create(challenge), 'wrong'), false);
    assert.equal(await codes.consume(await codes.create(challenge), 'secret'), true);
    assert.equal(await codes.consume(await codes.create(), undefined, true), false);
  });
});

describe('key store', () => {
  it('keeps keys, selection and variants per generation and removes one generation at a time', () => {
    const store = new InMemoryKeyStore<{ name: string }>();
    store.setEntry('g1', 'openai', { name: 'one' });
    store.setEntry('g2', 'openai', { name: 'two' });
    store.setSelected('g1', 'm');
    store.setVariants('g1', { m: 'fast' });
    store.removeSession('g1');
    assert.equal(store.getEntry('g1', 'openai'), undefined);
    assert.equal(store.getSelected('g1'), undefined);
    assert.equal(store.getVariants('g1'), undefined);
    assert.deepEqual(store.entriesFor('g2'), [{ name: 'two' }]);
    store.clear();
    assert.deepEqual(store.entriesFor('g2'), []);
  });
});

describe('event bus', () => {
  const connect = (hub: BusEventHub, id: string, received: unknown[]) =>
    hub.register({
      id,
      send: (channel, payload) => {
        received.push([channel, payload]);

        return true;
      }
    });

  it('delivers to a local client once, with no duplicate through the bus', () => {
    const hub = new BusEventHub(new InMemoryEventBus());
    const received: unknown[] = [];
    connect(hub, 'a', received);
    assert.equal(hub.broadcast('contrib:event' as never, { x: 1 } as never), 1);
    assert.equal(received.length, 1);
  });

  it('fans a broadcast and a push out to a client on another replica sharing the bus', () => {
    const bus = new InMemoryEventBus();
    const replicaA = new BusEventHub(bus);
    const replicaB = new BusEventHub(bus);
    const receivedByB: unknown[] = [];
    const receivedByA: unknown[] = [];
    connect(replicaA, 'a', receivedByA);
    connect(replicaB, 'b', receivedByB);
    assert.equal(replicaA.broadcast('contrib:event' as never, 1 as never), 1);
    assert.equal(receivedByB.length, 1);
    assert.equal(receivedByA.length, 1);
    assert.equal(replicaA.push('b', 'contrib:event' as never, 2 as never), false);
    assert.equal(receivedByB.length, 2);
    replicaA.broadcastExcept('b', 'contrib:event' as never, 3 as never);
    assert.equal(receivedByB.length, 2);
    assert.equal(receivedByA.length, 2);
  });

  it('stops delivering after dispose', () => {
    const bus = new InMemoryEventBus();
    const replicaA = new BusEventHub(bus);
    const replicaB = new BusEventHub(bus);
    const received: unknown[] = [];
    connect(replicaB, 'b', received);
    replicaB.dispose();
    replicaA.broadcast('contrib:event' as never, 1 as never);
    assert.equal(received.length, 0);
  });
});
