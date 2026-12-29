import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../support/stores';
import { EventBus } from '@mempengy/core/event-bus';
import { currentOwnerId, runAsOwner, runUnscoped } from '@mempengy/core/ownership';
import { readEveryChat } from '@mempengy/core/data/database/control-plane';

test('work done about a chat with no request behind it runs as the chat’s owner', async () => {
  const { threads } = openStores();
  const chat = await runAsOwner('hub:alice', () => threads.create(null, 'm'));
  assert.equal(currentOwnerId(), 'local', 'nobody is asking here');
  assert.equal(threads.ownerOf(chat.id), 'hub:alice');
  assert.equal(
    threads.runForChat(chat.id, () => currentOwnerId()),
    'hub:alice'
  );
  assert.equal(
    runAsOwner('hub:bob', () => threads.runForChat(chat.id, () => currentOwnerId())),
    'hub:alice',
    'the chat decides, not the stack'
  );
  assert.equal(
    runAsOwner('hub:bob', () => threads.runForChat('unknown', () => currentOwnerId())),
    'hub:bob',
    'a chat that is not known leaves the owner alone'
  );
});

test('a restart still knows every user’s chats', async () => {
  const { threads, appDb } = openStores();
  const alice = await runAsOwner('hub:alice', () => threads.create(null, 'm'));
  const bob = await runAsOwner('hub:bob', () => threads.create(null, 'm'));
  threads.prime(await readEveryChat(appDb));
  assert.equal(threads.ownerOf(alice.id), 'hub:alice');
  assert.equal(threads.ownerOf(bob.id), 'hub:bob');
});

test('a listener of the bus hears an event about a chat as that chat’s owner', async () => {
  const { threads } = openStores();
  const chat = await runAsOwner('hub:alice', () => threads.create(null, 'm'));
  const bus = new EventBus();
  bus.enterChat = (threadId, work) => threads.runForChat(threadId, work);
  const heardBy: string[] = [];
  bus.on('turnEnded', () => heardBy.push(currentOwnerId()));
  bus.emit('turnEnded', { threadId: chat.id, text: '', outcome: 'done' });
  assert.deepEqual(heardBy, ['hub:alice']);
});

test('a user may act on their own chats, and on no one else’s', async () => {
  const { threads } = openStores();
  const chat = await runAsOwner('hub:alice', () => threads.create(null, 'm'));
  assert.equal(
    runAsOwner('hub:alice', () => threads.isVisibleToCaller(chat.id)),
    true
  );
  assert.equal(
    runAsOwner('hub:bob', () => threads.isVisibleToCaller(chat.id)),
    false
  );
  assert.equal(
    runAsOwner('hub:bob', () => threads.isVisibleToCaller('unknown')),
    false,
    'a Hub user cannot name a chat that is not there'
  );
  assert.equal(threads.isVisibleToCaller('unknown'), true, 'the single-user app may, as before');
  assert.equal(
    runUnscoped(() => threads.isVisibleToCaller(chat.id)),
    true,
    'system work may'
  );
});
