import { wrapSqliteDatabase } from '../../src/main/persistence/sqlite-dialect';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { AIMessage, HumanMessage } from '@langchain/core/messages';
import { emptyCheckpoint } from '@langchain/langgraph';
import { DatabaseSaver } from '../../src/main/agent/checkpointer';
import { compactionNote } from '../../src/main/agent/internal-messages';
import { openStores } from '../support/stores';
import { migrateDatabase } from '../../src/main/migrations';
const identities = (db: DatabaseSync) =>
  Object.fromEntries(
    (db.prepare('SELECT id, kind, title_source AS source FROM threads ORDER BY id').all() as { id: string; kind: string; source: string }[]).map((row) => [
      row.id,
      [row.kind, row.source]
    ])
  );

test('a chosen title is kept even when it reads like one the app would write', async () => {
  const { threads, transcripts } = openStores();
  const chat = (await threads.create(null, 'm')).id;
  await transcripts.appendUser(chat, 'Budget');
  await threads.rename(chat, 'Budget');
  assert.equal(await threads.setGeneratedTitle(chat, 'Something else'), false);
  await threads.rename(chat, 'New chat');
  await transcripts.appendUser(chat, 'and another thing');
  assert.equal((await threads.get(chat))?.title, 'New chat');
});

test('opening a database again changes nothing', () => {
  const db = new DatabaseSync(':memory:');
  migrateDatabase(db);
  db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at, kind, title_source) VALUES ('t', 'New chat', 'm', 1, 1, 'chat', 'user')").run();
  migrateDatabase(db);
  assert.deepEqual(identities(db), { t: ['chat', 'user'] });
});

test('a compaction turn is found by its mark, and in older checkpoints by its prefix', async () => {
  const marked = compactionNote();
  marked.content = 'Reworded since.';
  const notes = { marked, old: new HumanMessage('[Mempengy] The earlier conversation was just summarized.') };
  for (const [name, note] of Object.entries(notes)) {
    const db = new DatabaseSync(':memory:');
    migrateDatabase(db);
    const saver = await DatabaseSaver.open(wrapSqliteDatabase(db));
    const save = (id: string, messages: unknown[], parent?: string) =>
      saver.put(
        { configurable: { thread_id: 't', checkpoint_ns: '', checkpoint_id: parent } },
        { ...emptyCheckpoint(), id, channel_values: { messages } },
        { source: 'loop', step: 1, parents: {} }
      );
    const talk = [new HumanMessage('hi'), new AIMessage('hello')];
    await save('1', talk);
    await save('2', [...talk, note], '1');
    await save('3', [...talk, note, new AIMessage('OK')], '2');
    const reopened = await DatabaseSaver.open(wrapSqliteDatabase(db));
    assert.equal(await reopened.checkpointBeforeCompact('t'), '1', name);
  }
});

test("a feature's mode is on for a chat until it is switched off, and shows on the chat's row", async () => {
  const { threads } = openStores();
  const chat = (await threads.create(null, 'm')).id;
  assert.deepEqual((await threads.get(chat))!.modes, []);
  await threads.setMode(chat, 'huddle', true);
  await threads.setMode(chat, 'huddle', true);
  assert.deepEqual((await threads.get(chat))!.modes, ['huddle']);
  assert.equal(await threads.hasMode(chat, 'huddle'), true);
  await threads.setMode(chat, 'huddle', false);
  assert.deepEqual((await threads.get(chat))!.modes, []);
});
