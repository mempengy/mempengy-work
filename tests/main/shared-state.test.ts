// The server's shared state on a real Postgres: two sets of stores on one database stand for two server processes. Needs a disposable
// database (PENGY_TEST_POSTGRES); the stores' own logic is the same on any engine, but LISTEN/NOTIFY and atomic DELETE are Postgres's.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openAppDatabase } from '@mempengy/core/domains';
import { storageRegistry } from '@mempengy/core/storage';
import { databaseFor } from '../support/postgres';
import { DatabaseEventBus, DatabasePairingStore, DatabaseSessionStore, type BusEnvelope } from '../../apps/server/src/state';

const postgres = databaseFor('shared');

async function openReplica() {
  const backend = await storageRegistry.openDatabase(postgres!);
  const db = await openAppDatabase(backend);
  assert.ok(backend.notifications);

  return {
    sessions: new DatabaseSessionStore(db),
    pairing: new DatabasePairingStore(db),
    bus: new DatabaseEventBus(db, backend.notifications, (failure) => assert.fail(failure.message)),
    close: async () => {
      await backend.notifications!.close();
      await db.destroy();
    }
  };
}

const waitFor = async (isDone: () => boolean) => {
  for (let i = 0; i < 100 && !isDone(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

test('a session made on one replica is valid on another, and ends on both', { skip: !postgres }, async () => {
  await storageRegistry.clearDatabase(postgres!);
  const first = await openReplica();
  const second = await openReplica();
  try {
    await first.sessions.put('s1', { expiresAt: Date.now() + 1000, generation: 'g1' });
    const seen = await second.sessions.get('s1');
    assert.equal(seen?.generation, 'g1');
    const removed = await second.sessions.delete('s1');
    assert.equal(removed?.generation, 'g1');
    assert.equal(await first.sessions.get('s1'), undefined);
  } finally {
    await first.close();
    await second.close();
  }
});

test('a pairing code can be taken once, whichever replica asks, even at the same moment', { skip: !postgres }, async () => {
  const first = await openReplica();
  const second = await openReplica();
  try {
    const now = Date.now();
    assert.equal(await first.pairing.add('code-a', { expiresAt: now + 60_000 }, { now, limit: 2 }), true);
    assert.equal(await first.pairing.add('code-b', { expiresAt: now + 60_000 }, { now, limit: 2 }), true);
    assert.equal(await second.pairing.add('code-c', { expiresAt: now + 60_000 }, { now, limit: 2 }), false);
    const taken = await Promise.all([first.pairing.take('code-a'), second.pairing.take('code-a'), first.pairing.take('code-a'), second.pairing.take('code-a')]);
    assert.equal(taken.filter(Boolean).length, 1);
  } finally {
    await first.close();
    await second.close();
  }
});

test('an event published on one replica reaches the other, long ones too, in order', { skip: !postgres }, async () => {
  const first = await openReplica();
  const second = await openReplica();
  try {
    const heard: string[] = [];
    second.bus.subscribe((envelope: BusEnvelope) =>
      heard.push(JSON.stringify(envelope.message).length > 9000 ? 'long' : (envelope.message as { channel: string }).channel)
    );
    // Listening starts in the background: wait until a message gets through.
    for (let i = 0; i < 40 && heard.length === 0; i++) {
      first.bus.publish({ origin: 'a', message: { kind: 'broadcast', channel: 'probe' as never, payload: {} } });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    heard.length = 0;
    first.bus.publish({ origin: 'a', message: { kind: 'broadcast', channel: 'one' as never, payload: {} } });
    first.bus.publish({ origin: 'a', message: { kind: 'broadcast', channel: 'two' as never, payload: { text: 'x'.repeat(20_000) } } });
    first.bus.publish({ origin: 'a', message: { kind: 'broadcast', channel: 'three' as never, payload: {} } });
    await waitFor(() => heard.length >= 3);
    assert.deepEqual(heard, ['one', 'long', 'three']);
  } finally {
    await first.close();
    await second.close();
  }
});
