import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../support/stores';
import { SessionStore } from '../../src/main/sessions';
import { HuddleStore } from '../../contrib/huddle/server/store';

test('side chats and huddle members are left out of the chat list and of search', () => {
  const { db, threads, transcripts } = openStores();
  const sessions = new SessionStore(threads, transcripts);
  const chat = () => {
    const { id } = threads.create(null, 'm');
    sessions.user(id, 'pelican', { attachments: [], checkpointId: null });

    return id;
  };

  const own = chat();
  threads.markSideChat(chat(), { type: 'general', label: 'l', quote: '' });
  const huddles = new HuddleStore(db);
  huddles.addMember(huddles.create(own, 'goal').id, chat(), { id: 'h', name: 'H', prompt: '', initials: 'H', color: 2, short: '' });
  assert.deepEqual(
    threads.list().map((thread) => thread.id),
    [own]
  );
  assert.deepEqual(
    transcripts.search('pelican').map((hit) => hit.threadId),
    [own]
  );
});
