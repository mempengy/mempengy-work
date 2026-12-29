// A conversation saved before messages were kept apart from the checkpoints that hold them: a database and an export file as that version
// wrote them (`fixtures/old-history`: two turns, each with a tool call). They must keep working, and never be rewritten.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { tool } from 'langchain';
import { z } from 'zod';
import { AgentService } from '@mempengy/core/agent/service';
import { appPaths } from '@mempengy/core/paths';
import { DataTransfer } from '@mempengy/core/transfer/service';
import { openAppDatabase } from '@mempengy/core/domains';
import { storageRegistry } from '@mempengy/core/storage';
import { artifactsOn, forkState, rewindState, saverOn, storesOn } from '../support/stores';

const fixture = (name: string) => join(import.meta.dirname, '../fixtures/old-history', name);
const state = JSON.parse(readFileSync(fixture('state.json'), 'utf8')) as { chatId: string; checkpoints: string[] };

/** Calls a tool for each question and then answers, keeping the questions it was shown. */
class Scripted extends BaseChatModel {
  asked: string[] = [];

  constructor() {
    super({});
  }

  _llmType() {
    return 'scripted';
  }

  bindTools() {
    return this;
  }

  async _generate(): Promise<ChatResult> {
    return { generations: [{ message: new AIMessageChunk({ content: 'ok' }), text: 'ok' }] };
  }

  async *_streamResponseChunks(messages: BaseMessage[]) {
    this.asked = messages.filter((message) => message.getType() === 'human').map((message) => message.text);
    const isQuestion = messages.at(-1)!.getType() === 'human';
    const message = isQuestion
      ? new AIMessageChunk({ content: '', tool_call_chunks: [{ id: `call-${messages.length}`, name: 'look', args: '{}', index: 0 }] })
      : new AIMessageChunk({ content: 'answer' });
    yield new ChatGenerationChunk({ text: message.text, message });
  }
}

const look = tool(async () => 'seen '.repeat(100), { name: 'look', description: 'look', schema: z.object({}) });

/** The app on a library file: its stores, an agent, and the transfer of its data. */
async function library(databaseFile = join(mkdtempSync(join(tmpdir(), 'pengy-old-')), 'library.db')) {
  const top = mkdtempSync(join(tmpdir(), 'pengy-old-'));
  // Opened the way the app opens it, so that the migrations run on what is there.
  const appDb = await openAppDatabase(await storageRegistry.openDatabase(`sqlite:${databaseFile}`));
  const stores = { appDb, ...storesOn(appDb) };
  const saver = saverOn(stores.appDb);
  const model = new Scripted();
  const service = new AgentService({ resolveModel: () => model, tools: () => [look], checkpointer: saver });
  const transfer = new DataTransfer({
    db: stores.appDb,
    threads: stores.threads,
    transcripts: stores.transcripts,
    artifacts: artifactsOn(stores.appDb),
    paths: appPaths(join(top, 'data'), join(top, 'cache')),
    appVersion: '1.0.0',
    features: { exportData: () => ({}), importData: () => undefined },
    onProgress: () => {}
  });
  /** Asks in a chat, and returns the questions the model was shown. */
  const ask = async (threadId: string, question: string) => {
    await service.send({ threadId, workspace: top, model: 'x', permission: 'auto' }, question, () => {});

    return model.asked;
  };

  const rows = async () => ({
    checkpoints: await stores.appDb.selectFrom('lg_checkpoints').selectAll().orderBy('thread').orderBy('id').execute(),
    writes: await stores.appDb.selectFrom('lg_writes').selectAll().orderBy('thread').orderBy('checkpoint_id').orderBy('task_id').orderBy('idx').execute(),
    messages: await stores.appDb.selectFrom('lg_messages').select(['thread', 'hash']).execute()
  });

  return { ...stores, top, saver, service, transfer, ask, rows };
}

/** Every message kept is held by a row of its chat. */
function assertNoStrays({ checkpoints, writes, messages }: Awaited<ReturnType<Awaited<ReturnType<typeof library>>['rows']>>) {
  const held = new Set(
    [...checkpoints, ...writes].flatMap((row) => (JSON.parse(row.message_hashes ?? '[]') as string[]).map((hash) => `${row.thread} ${hash}`))
  );
  assert.deepEqual(
    messages.filter((message) => !held.has(`${message.thread} ${message.hash}`)),
    []
  );
}

const oldDatabase = () => {
  const path = join(mkdtempSync(join(tmpdir(), 'pengy-old-db-')), 'library.db');
  writeFileSync(path, gunzipSync(readFileSync(fixture('library.db.gz'))));

  return path;
};

const QUESTIONS = ['first question', 'second question'];

test('a database from before messages were kept apart is opened, continued, forked and rewound, its old rows untouched', async () => {
  const app = await library(oldDatabase());
  const chat = state.chatId;
  const before = await app.rows();
  assert.ok(before.checkpoints.length > 0 && before.checkpoints.every((row) => row.message_hashes === null));
  assert.equal(await app.saver.latestCheckpointId(chat), state.checkpoints[1]);

  assert.deepEqual(await app.ask(chat, 'third question'), [...QUESTIONS, 'third question']);
  const after = await app.rows();
  const oldIds = new Set(before.checkpoints.map((row) => row.id));
  assert.deepEqual(
    after.checkpoints.filter((row) => oldIds.has(row.id)),
    before.checkpoints
  );

  assert.ok(after.messages.length > 0);
  assertNoStrays(after);

  const forked = await forkState(app.appDb, chat, state.checkpoints[0]);
  assert.deepEqual(await app.ask(forked, 'on the fork'), ['first question', 'on the fork']);

  await rewindState(app.appDb, chat, state.checkpoints[0]);
  app.service.forget(chat);
  assert.deepEqual(await app.ask(chat, 'after the rewind'), ['first question', 'after the rewind']);
  assertNoStrays(await app.rows());

  // Another process, with nothing in memory, sees the same.
  const reopened = saverOn(app.appDb);
  assert.equal(await reopened.latestCheckpointId(chat), await app.saver.latestCheckpointId(chat));

  const exported = join(app.top, 'export.zip');
  await app.transfer.export(exported);
  const other = await library();
  await other.transfer.preview(exported);
  await other.transfer.import();
  assert.deepEqual(await other.ask(chat, 'elsewhere'), ['first question', 'after the rewind', 'elsewhere']);
  assert.deepEqual(await other.ask(forked, 'elsewhere too'), ['first question', 'on the fork', 'elsewhere too']);
});

test('an export file from before messages were kept apart is brought in and continued', async () => {
  const app = await library();
  await app.transfer.preview(fixture('export.zip'));
  await app.transfer.import();
  assert.deepEqual(await app.ask(state.chatId, 'third question'), [...QUESTIONS, 'third question']);
  await rewindState(app.appDb, state.chatId, state.checkpoints[0]);
  app.service.forget(state.chatId);
  assert.deepEqual(await app.ask(state.chatId, 'again'), ['first question', 'again']);
});
