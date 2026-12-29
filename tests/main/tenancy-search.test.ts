import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'kysely';
import { openStores } from '../support/stores';
import { ArtifactStore } from '@mempengy/core/artifacts';
import { runAsOwner, runUnscoped } from '@mempengy/core/ownership';

test('searching what was said finds only the chats of whoever searches', async () => {
  const { threads, transcripts } = openStores();
  const chatOf = (ownerId: string) =>
    runAsOwner(ownerId, async () => {
      const thread = await threads.create(null, 'm');
      transcripts.appendUser(thread.id, `the zebra belongs to ${ownerId}`, { attachments: [], checkpointId: null });
      await transcripts.flushAll();

      return thread.id;
    });
  const aliceChat = await chatOf('alice');
  const bobChat = await chatOf('bob');

  const foundBy = async (ownerId: string) => {
    const hits = await runAsOwner(ownerId, () => transcripts.search('zebra'));

    return hits.map((hit) => hit.threadId);
  };

  assert.deepEqual(await foundBy('alice'), [aliceChat]);
  assert.deepEqual(await foundBy('bob'), [bobChat]);

  const scoped = await runAsOwner('bob', () => transcripts.searchScoped('zebra', { threadId: aliceChat }));
  assert.deepEqual(scoped, [], 'naming another user’s chat does not open it');
});

test('searching documents finds only the documents of whoever searches', async () => {
  const { appDb, threads } = openStores();
  const artifacts = new ArtifactStore(appDb);
  const chatOf = (ownerId: string) =>
    runAsOwner(ownerId, async () => {
      const thread = await threads.create(null, 'm');
      await artifacts.create(thread.id, 'Zebra plan', `the zebra belongs to ${ownerId}`);

      return thread.id;
    });
  const aliceChat = await chatOf('alice');
  await chatOf('bob');

  const found = await runAsOwner('alice', () => artifacts.search('zebra', 'work'));
  assert.deepEqual(
    found.map((hit) => hit.threadId),
    [aliceChat]
  );
});

test('a hand-written query on users’ tables that does not say whose rows it means is refused', async () => {
  const { appDb } = openStores();
  const readAll = () => sql`SELECT id FROM threads`.execute(appDb);

  await assert.rejects(async () => runAsOwner('alice', readAll), /does not say whose rows/);
  await assert.doesNotReject(async () => runUnscoped(readAll));
});
