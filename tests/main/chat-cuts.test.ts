// A fork, a rewind and a delete are each one change to the data: when its last part fails, none of it stays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HumanMessage } from '@langchain/core/messages';
import { emptyCheckpoint } from '@langchain/langgraph';
import { createDatabaseData } from '@mempengy/core/data/database';
import { artifactsOn, openStores, saverOn } from '../support/stores';

/** A chat with a transcript, a saved state of two steps, a document with a comment, and a message waiting. */
async function setUp() {
  const { db, appDb, appData, threads, transcripts } = openStores();
  const { id: chat } = await threads.create(null, 'm');
  const saver = saverOn(appDb);
  const save = (id: string, parent?: string) =>
    saver.put(
      { configurable: { thread_id: chat, checkpoint_ns: '', checkpoint_id: parent } },
      { ...emptyCheckpoint(), id, channel_values: { messages: [new HumanMessage({ content: id, id })] } },
      { source: 'loop', step: 1, parents: {} }
    );
  await transcripts.appendUser(chat, 'one');
  const second = await transcripts.appendUser(chat, 'two');
  await save('1');
  await save('2', '1');
  const document = await artifactsOn(appDb).create(chat, 'Brief', 'Ten.');
  await appData.comments.add(chat, document.id, { quote: 'Ten.', body: 'Why?', author: 'user' });
  await threads.setQueue(chat, { items: [{ id: 'q', text: 'next', attachments: [] }], paused: false });
  const { threads: kept } = createDatabaseData(appDb);
  const tables = ['threads', 'items', 'lg_checkpoints', 'lg_messages', 'artifacts', 'comments', 'thread_meta'];
  const contents = () => tables.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all());
  /** Makes the database refuse one kind of change, as a lost connection would end it there. */
  const failOn = (change: string) => db.exec(`CREATE TRIGGER lost BEFORE ${change} BEGIN SELECT RAISE(ABORT, 'connection lost'); END`);

  return { kept, chat, second, contents, failOn };
}

test('a fork that fails at its last part leaves nothing of it', async () => {
  const { kept, chat, contents, failOn } = await setUp();
  const before = contents();
  failOn('INSERT ON comments');
  await assert.rejects(kept.fork(chat, { title: 'Fork', titleSource: 'user', parentId: chat, items: {}, hasDocuments: true }), /connection lost/);
  assert.deepEqual(contents(), before);
});

test('a rewind that fails at its last part cuts nothing', async () => {
  const { kept, chat, second, contents, failOn } = await setUp();
  const before = contents();
  failOn('UPDATE ON threads');
  await assert.rejects(kept.rewind(chat, { itemId: second, upToCheckpointId: '1' }), /connection lost/);
  assert.deepEqual(contents(), before);
});

test('a delete that fails at its last part removes nothing', async () => {
  const { kept, chat, contents, failOn } = await setUp();
  const before = contents();
  failOn('DELETE ON threads');
  await assert.rejects(kept.delete(chat), /connection lost/);
  assert.deepEqual(contents(), before);
});
