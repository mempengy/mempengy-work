// What the checkpointer takes the data to have, and what it keeps in memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { HumanMessage } from '@langchain/core/messages';
import { emptyCheckpoint } from '@langchain/langgraph';
import { DatabaseSaver } from '@mempengy/core/agent/checkpointer';
import { DatabaseCheckpoints } from '@mempengy/core/data/database/checkpoints';
import type { CheckpointData, StoredMessage } from '@mempengy/core/data/checkpoint-types';
import { openTestDb } from '../support/db-fixture';
import { addChats } from '../support/stores';

async function setUp(idleMs?: number) {
  const { appDb } = openTestDb();
  await addChats(appDb, 'T');
  const kept = new DatabaseCheckpoints(appDb);
  const sent: number[] = [];
  const counted: CheckpointData = {
    load: (threadId) => kept.load(threadId),
    save: (threadId, checkpoint, messages: StoredMessage[]) => {
      sent.push(messages.length);

      return kept.save(threadId, checkpoint, messages);
    },
    saveWrites: (threadId, writes, messages) => kept.saveWrites(threadId, writes, messages),
    truncate: (threadId, keep) => kept.truncate(threadId, keep),
    copy: (from, to, keep) => kept.copy(from, to, keep),
    delete: (threadId) => kept.delete(threadId)
  };

  return { kept, sent, saver: new DatabaseSaver(counted, idleMs) };
}

const talk = ['one', 'two', 'three'].map((text) => new HumanMessage({ content: text, id: text }));
const save = (saver: DatabaseSaver, id: string, length: number) =>
  saver.put(
    { configurable: { thread_id: 'T', checkpoint_ns: '' } },
    { ...emptyCheckpoint(), id, channel_values: { messages: talk.slice(0, length) } },
    { source: 'loop', step: 1, parents: {} }
  );
const textsOf = async (saver: DatabaseSaver, id: string) => {
  const tuple = await saver.getTuple({ configurable: { thread_id: 'T', checkpoint_ns: '', checkpoint_id: id } });

  return (tuple?.checkpoint.channel_values.messages as HumanMessage[]).map((message) => message.text);
};

test('only the messages the data does not have are sent, and those it turns out to have lost are sent again', async () => {
  const { kept, sent, saver } = await setUp();
  await save(saver, '1', 2);
  await save(saver, '2', 3);
  assert.deepEqual(sent, [2, 1]);

  // Cleared behind the saver's back.
  await kept.delete('T');
  await save(saver, '3', 3);
  assert.deepEqual(sent, [2, 1, 0, 3]);
  const state = await kept.load('T');
  assert.equal(state.messages.length, 3);
});

test('an idle chat is let go and read again when asked for, and a held one stays', async () => {
  const { saver } = await setUp(20);
  await save(saver, '1', 2);
  const letGo = saver.hold('T');
  await sleep(100);
  assert.equal(saver.isLoaded('T'), true);
  letGo();
  await sleep(100);
  assert.equal(saver.isLoaded('T'), false);
  assert.deepEqual(await textsOf(saver, '1'), ['one', 'two']);
});
