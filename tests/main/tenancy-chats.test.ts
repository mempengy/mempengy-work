import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../support/stores';
import { EventHub } from '@mempengy/core/platform/types';
import { runAsOwner, runUnscoped } from '@mempengy/core/ownership';
import { SessionStore, type Sink } from '@mempengy/core/sessions';
import type { ChatDelta } from '@mempengy/shared/session';

function window() {
  const got: ChatDelta[] = [];
  const sink: Sink = { send: (delta) => got.push(delta), alive: () => true };

  return { got, sink };
}

async function setup() {
  const { threads, transcripts } = openStores();
  const sessions = new SessionStore(threads, transcripts);
  const thread = await runAsOwner('alice', () => threads.create(null, 'm'));

  return { sessions, id: thread.id };
}

test('a chat’s changes reach only its owner’s windows, and only its owner can open it', async () => {
  const { sessions, id } = await setup();
  const alice = window();
  const bob = window();
  runAsOwner('alice', () => sessions.attach(alice.sink));
  runAsOwner('bob', () => sessions.attach(bob.sink));

  await runAsOwner('alice', async () => {
    await sessions.user(id, 'private question', { attachments: [], checkpointId: null });
    sessions.emit(id, { type: 'run_start', threadId: id });
  });

  assert.ok(alice.got.length >= 2);
  assert.deepEqual(bob.got, []);
  assert.deepEqual(
    runAsOwner('bob', () => sessions.attach(bob.sink)),
    [],
    'bob is not told about alice’s running chat'
  );
  assert.deepEqual(
    runAsOwner('alice', () => sessions.attach(alice.sink)).map((live) => live.threadId),
    [id]
  );

  await assert.rejects(
    runAsOwner('bob', () => sessions.ensure(id)),
    /Chat not found/
  );
  await assert.rejects(
    runAsOwner('bob', () => sessions.user(id, 'hello', { attachments: [], checkpointId: null })),
    /Chat not found/
  );
  assert.throws(() => runAsOwner('bob', () => sessions.snapshot(id)), /Chat not found/);
});

test('bob cannot open a chat id that is only in the database as alice’s', async () => {
  const { sessions, id } = await setup();
  await assert.rejects(
    runAsOwner('bob', () => sessions.ensure(id)),
    /Chat not found/
  );
  await runAsOwner('alice', () => sessions.ensure(id));
});

test('events sent while acting for a user reach only that user’s clients', () => {
  const hub = new EventHub();
  const received: Record<string, number> = { alice: 0, bob: 0, local: 0 };
  for (const [id, ownerId] of [
    ['alice', 'alice'],
    ['bob', 'bob'],
    ['local', undefined]
  ] as const) {
    hub.register({
      id,
      ownerId,
      send: () => {
        received[id]++;

        return true;
      }
    });
  }

  runAsOwner('alice', () => hub.broadcast('places:changed', null));
  assert.deepEqual(received, { alice: 1, bob: 0, local: 1 });
  runUnscoped(() => hub.broadcast('places:changed', null));
  assert.deepEqual(received, { alice: 2, bob: 1, local: 2 });
  hub.broadcast('places:changed', null);
  assert.deepEqual(received, { alice: 3, bob: 2, local: 3 }, 'work outside any request is system work');
  runAsOwner('bob', () => hub.broadcastExcept('local', 'places:changed', null));
  assert.deepEqual(received, { alice: 3, bob: 3, local: 3 });
});

test('a chat touched before it was opened still opens with all that was said in it', async () => {
  const { threads, transcripts } = openStores();
  const before = new SessionStore(threads, transcripts);
  await runAsOwner('alice', async () => {
    const { id } = await threads.create(null, 'm');
    await before.user(id, 'said before the restart', { attachments: [], checkpointId: null });
    await before.flush();

    const restarted = new SessionStore(threads, transcripts);
    restarted.snapshot(id);
    restarted.emit(id, { type: 'run_start', threadId: id });

    const { state } = await restarted.ensure(id);
    assert.match(JSON.stringify(state.blocks), /said before the restart/);
    assert.equal(state.status, 'running', 'and with what happened since');
  });
});

test('two who open a chat at once do not lose what is said after the first of them has it', async () => {
  const { threads, transcripts } = openStores();
  await runAsOwner('alice', async () => {
    const { id } = await threads.create(null, 'm');
    const sessions = new SessionStore(threads, transcripts);
    sessions.snapshot(id);

    const [, opened] = await Promise.all([sessions.user(id, 'hello', { attachments: [], checkpointId: null }), sessions.ensure(id)]);
    assert.ok(opened.state.blocks.length <= 1);
    const { state } = await sessions.ensure(id);
    assert.equal(state.blocks.length, 1, 'the message is there once');
    assert.equal(state.status, 'running');
  });
});
