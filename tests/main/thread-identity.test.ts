import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { migrate } from 'drizzle-orm/node-sqlite/migrator';
import { AIMessage, HumanMessage } from '@langchain/core/messages';
import { emptyCheckpoint } from '@langchain/langgraph';
import { SqliteSaver } from '../../src/main/agent/checkpointer';
import { compactionNote } from '../../src/main/agent/internal-messages';
import { withoutPart } from '../support/export-files';
import { openStores } from '../support/stores';
import { migrateDatabase } from '../../src/main/migrations';
import { exportAll } from '../../src/main/transfer/export';
import { applyImport } from '../../src/main/transfer/import';

const MIGRATIONS = join(import.meta.dirname, '../../drizzle');
const temporaryFolder = () => mkdtempSync(join(tmpdir(), 'identity-'));

/** A database as the build before chats had a recorded kind left it. */
function openOldDatabase(path: string) {
  const migrationsFolder = temporaryFolder();
  for (const step of readdirSync(MIGRATIONS).filter((name) => name < '20261222202843')) {
    cpSync(join(MIGRATIONS, step), join(migrationsFolder, step), { recursive: true });
  }

  const db = new DatabaseSync(path);
  migrate(drizzle({ client: db }), { migrationsFolder });

  return db;
}

function seedOldChats(db: DatabaseSync) {
  const addThread = (id: string, title: string, parentId: string | null = null) =>
    db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at, parent_thread_id) VALUES (?, ?, 'm', 1, 1, ?)").run(id, title, parentId);
  const say = (id: string, text: string, attachments?: { name: string }[]) =>
    db.prepare("INSERT INTO items (thread_id, kind, json, at) VALUES (?, 'user', ?, 1)").run(id, JSON.stringify({ text, attachments }));
  addThread('empty', 'New chat');
  addThread('untitled', 'help me plan a trip');
  say('untitled', 'help me  plan a trip');
  addThread('picture', 'shot.png');
  say('picture', '', [{ name: 'shot.png' }]);
  addThread('named', 'Lisbon');
  say('named', 'help me plan a trip');
  addThread('side', 'Side chat · The plan', 'named');
  addThread('side-named', 'My aside', 'named');
  for (const [id, label] of [
    ['side', 'The plan'],
    ['side-named', 'The plan']
  ]) {
    db.prepare("INSERT INTO side_chats VALUES (?, 'chat', ?, '')").run(id, label);
  }

  addThread('worker', 'Worker · tests', 'named');
  db.prepare(
    "INSERT INTO workers (thread_id, parent_thread_id, name, branch, path, base_commit, status, created_at) VALUES ('worker', 'named', 'tests', 'b', '/p', 'c', 'done', 1)"
  ).run();
  addThread('member', 'Critic', 'named');
  db.prepare("INSERT INTO huddles (id, thread_id, status, budget_tokens, started_at) VALUES ('h', 'named', 'ended', 1, 1)").run();
  db.prepare("INSERT INTO huddle_members (thread_id, huddle_id, hat_id, name, status, created_at) VALUES ('member', 'h', 'critic', 'Critic', 'done', 1)").run();
  addThread('lost-member', 'Critic', 'gone');
  say('lost-member', '[Huddle] Goal: price it');
  addThread('lost-fork', 'Plan (fork)', 'gone');
  say('lost-fork', 'Try another angle');
  addThread('quoting', 'Notes');
  say('quoting', '[Huddle] Goal: what does this line mean?');
}

const EXPECTED = {
  empty: ['chat', 'default'],
  'lost-fork': ['chat', 'user'],
  // The huddle's record of who was a member is not read any more: a chat that lost its parent is an ordinary chat.
  'lost-member': ['chat', 'user'],
  member: ['agent', 'user'],
  named: ['chat', 'user'],
  picture: ['chat', 'provisional'],
  quoting: ['chat', 'user'],
  side: ['side', 'provisional'],
  'side-named': ['side', 'user'],
  untitled: ['chat', 'provisional'],
  worker: ['worker', 'user']
};
const identities = (db: DatabaseSync) =>
  Object.fromEntries(
    (db.prepare('SELECT id, kind, title_source AS source FROM threads ORDER BY id').all() as { id: string; kind: string; source: string }[]).map((row) => [
      row.id,
      [row.kind, row.source]
    ])
  );

test('an older database learns what each chat is and where its title came from', () => {
  const path = join(temporaryFolder(), 'old.db');
  const old = openOldDatabase(path);
  seedOldChats(old);
  old.close();
  const { db, threads } = openStores(path);
  assert.deepEqual(identities(db), EXPECTED);
  assert.deepEqual(threads.orphanedAgentChats(), []);
  const listed = threads.list().map((thread) => thread.id);
  assert.deepEqual(listed.sort(), ['empty', 'lost-fork', 'lost-member', 'named', 'picture', 'quoting', 'untitled', 'worker']);
});

test('an export from an older build gets the same, and the chats already here keep what they have', async () => {
  const folder = temporaryFolder();
  const old = openOldDatabase(':memory:');
  seedOldChats(old);
  old.exec('CREATE TABLE chat_modes (thread_id TEXT, feature TEXT)'); // as below: only so that today's exporter can read it
  old.exec('CREATE TABLE huddle_questions (id INTEGER)'); // only so that today's exporter can read it: the part is taken out again below
  const dir = join(folder, 'pengy');
  mkdirSync(dir);
  const out = join(folder, 'out.zip');
  await exportAll({ db: old, dir, workspaceRoot: join(folder, 'work'), appVersion: 'old', memory: [], out, readable: () => [] });

  const { db, threads, transcripts } = openStores();
  const own = threads.create(null, 'm', { title: 'Mine' });
  transcripts.appendUser(own.id, 'Mine');
  await applyImport({
    path: await withoutPart(out, 'data/huddle_questions.jsonl'),
    db,
    dir,
    workspaceRoot: join(folder, 'work'),
    memory: { add: () => undefined }
  });
  // Workers are no longer part of an export: an old worker chat comes in as a chat a feature ran, which the list leaves out.
  assert.deepEqual(identities(db), { ...EXPECTED, worker: ['agent', 'user'], [own.id]: ['chat', 'user'] });
});

test('a chosen title is kept even when it reads like one the app would write', () => {
  const { threads, transcripts } = openStores();
  const chat = threads.create(null, 'm').id;
  transcripts.appendUser(chat, 'Budget');
  threads.rename(chat, 'Budget');
  assert.equal(threads.setGeneratedTitle(chat, 'Something else'), false);
  threads.rename(chat, 'New chat');
  transcripts.appendUser(chat, 'and another thing');
  assert.equal(threads.get(chat)?.title, 'New chat');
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
    const saver = new SqliteSaver(db);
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
    assert.equal(await new SqliteSaver(db).checkpointBeforeCompact('t'), '1', name);
  }
});

test("a feature's mode is on for a chat until it is switched off, and shows on the chat's row", () => {
  const { threads } = openStores();
  const chat = threads.create(null, 'm').id;
  assert.deepEqual(threads.get(chat)!.modes, []);
  threads.setMode(chat, 'huddle', true);
  threads.setMode(chat, 'huddle', true);
  assert.deepEqual(threads.get(chat)!.modes, ['huddle']);
  assert.equal(threads.hasMode(chat, 'huddle'), true);
  threads.setMode(chat, 'huddle', false);
  assert.deepEqual(threads.get(chat)!.modes, []);
});
