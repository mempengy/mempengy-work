import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addSideChat, openStores } from '../support/stores';
import { SessionStore } from '@mempengy/core/sessions';
import { newHuddleStore } from '../support/huddle-db';

test('side chats and huddle members are left out of the chat list and of search', async () => {
  const { db, threads, transcripts } = openStores();
  const sessions = new SessionStore(threads, transcripts);
  const chat = async () => {
    const { id } = await threads.create(null, 'm');
    await sessions.user(id, 'pelican', { attachments: [], checkpointId: null });

    return id;
  };

  const own = await chat();
  await sessions.user(await addSideChat(threads, own), 'pelican', { attachments: [], checkpointId: null });
  const huddles = newHuddleStore(db);
  huddles.addMember(huddles.create(own, 'goal').id, await chat(), { id: 'h', name: 'H', prompt: '', initials: 'H', color: 2, short: '' });
  assert.deepEqual(
    (await threads.list()).map((thread) => thread.id),
    [own]
  );
  assert.deepEqual(
    (await transcripts.search('pelican')).map((hit) => hit.threadId),
    [own]
  );
});
