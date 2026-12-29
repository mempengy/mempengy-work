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
    head: (threadId) => kept.head(threadId),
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

/** Two savers on one database, as two servers have. */
async function twoServers() {
  const { appDb } = openTestDb();
  await addChats(appDb, 'T');
  const kept = new DatabaseCheckpoints(appDb);

  return { kept, one: new DatabaseSaver(kept), two: new DatabaseSaver(kept) };
}

const saveAfter = (saver: DatabaseSaver, id: string, length: number, parent?: string) =>
  saver.put(
    { configurable: { thread_id: 'T', checkpoint_ns: '', checkpoint_id: parent } },
    { ...emptyCheckpoint(), id, channel_values: { messages: talk.slice(0, length) } },
    { source: 'loop', step: 1, parents: {} }
  );
const latestTexts = async (saver: DatabaseSaver) => textsOf(saver, (await saver.latestCheckpointId('T'))!);

test('a chat continued on another server is read again, and what that one added is seen', async () => {
  const { one, two } = await twoServers();
  await saveAfter(one, '1', 1);
  await saveAfter(two, '2', 2, '1');
  await one.refresh('T');
  assert.deepEqual(await latestTexts(one), ['one', 'two']);
  await saveAfter(two, '3', 3, '2');
  assert.equal(await one.latestCheckpointId('T'), '3');
});

test('a chat rewound or cleared on another server is not continued from what was dropped', async () => {
  const { kept, one, two } = await twoServers();
  await saveAfter(one, '1', 1);
  await saveAfter(one, '2', 2, '1');
  await two.truncateTo('T', '1');
  await one.refresh('T');
  assert.deepEqual(await latestTexts(one), ['one']);

  await kept.delete('T');
  assert.equal(await one.latestCheckpointId('T'), null);
});

test("a task's writes that another server added are seen too", async () => {
  const { one, two } = await twoServers();
  const step = { configurable: { thread_id: 'T', checkpoint_ns: '', checkpoint_id: '1' } };
  await saveAfter(one, '1', 1);
  await two.putWrites(step, [['messages', talk.slice(1, 2)]], 'task');
  await one.refresh('T');
  assert.equal((await one.getTuple(step))?.pendingWrites?.length, 1);
});

test('a save that failed is not continued from', async () => {
  const { appDb } = openTestDb();
  await addChats(appDb, 'T');
  const kept = new DatabaseCheckpoints(appDb);
  let isFailing = false;
  const saver = new DatabaseSaver({
    load: (threadId) => kept.load(threadId),
    head: (threadId) => kept.head(threadId),
    save: (threadId, checkpoint, messages) => (isFailing ? Promise.reject(new Error('the connection was lost')) : kept.save(threadId, checkpoint, messages)),
    saveWrites: (threadId, writes, messages) => kept.saveWrites(threadId, writes, messages),
    truncate: (threadId, keep) => kept.truncate(threadId, keep),
    copy: (from, to, keep) => kept.copy(from, to, keep),
    delete: (threadId) => kept.delete(threadId)
  });
  await saveAfter(saver, '1', 1);
  isFailing = true;
  await assert.rejects(saveAfter(saver, '2', 2, '1'), /connection was lost/);
  isFailing = false;
  assert.equal(await saver.latestCheckpointId('T'), '1');
  assert.deepEqual(await latestTexts(saver), ['one']);
});
