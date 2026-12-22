import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ThreadStore } from '../../src/main/db';
import { SessionStore } from '../../src/main/sessions';
import { HuddleStore } from '../../src/main/huddle/store';

test('side chats and huddle members are left out of the chat list and of search', () => {
  const threads = new ThreadStore(':memory:');
  const sessions = new SessionStore(threads);
  const chat = () => {
    const { id } = threads.create(null, 'm');
    sessions.user(id, 'pelican', { attachments: [], checkpointId: null });

    return id;
  };

  const own = chat();
  threads.markSideChat(chat(), { type: 'general', label: 'l', quote: '' });
  const huddles = new HuddleStore(threads.db);
  huddles.addMember(huddles.create(own, 'goal').id, chat(), { id: 'h', name: 'H', prompt: '', initials: 'H', color: 2, short: '' });
  assert.deepEqual(
    threads.list().map((thread) => thread.id),
    [own]
  );
  assert.deepEqual(
    threads.search('pelican').map((hit) => hit.threadId),
    [own]
  );
});
