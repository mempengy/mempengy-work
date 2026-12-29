import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dataSideOf, type TestDb, wrapFeatureDatabase } from '../../support/db-fixture';
import { createHuddleData, type HuddleDatabase } from '@mempengy/features/huddle/data/database';
import { ID_FLOOR } from '@mempengy/features/huddle/data/row-ids';
import { shiftExported } from '@mempengy/features/huddle/server/import-shift';
import { huddleFixture as open } from '../../support/huddle-db';

const dataOn = (db: TestDb) => createHuddleData(dataSideOf(wrapFeatureDatabase<HuddleDatabase>(db)));

const all = (db: TestDb, sql: string) =>
  db
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));

/** A chat's huddle: one member, a message that names a document and a comment, a reply to it, a question about it, and an inbox line. */
function seed(db: TestDb, chat: string) {
  db.prepare("INSERT INTO huddles (id, thread_id, status, budget_tokens, started_at) VALUES (?, ?, 'ended', 1, 1)").run(`${chat}-huddle`, chat);
  db.prepare("INSERT INTO huddle_members (thread_id, huddle_id, hat_id, name, status, created_at) VALUES (?, ?, 'critic', 'Critic', 'done', 1)").run(
    `${chat}-critic`,
    `${chat}-huddle`
  );
  const post = (rootId: number | null) =>
    db
      .prepare(
        "INSERT INTO huddle_messages (huddle_id, \"from\", root_id, artifact_id, comment_id, body, created_at) VALUES (?, 'user', ?, 1, 1, '[[doc:1|Doc]]', 1)"
      )
      .run(`${chat}-huddle`, rootId).lastInsertRowid;
  const reply = Number(post(Number(post(null))));
  db.prepare('INSERT INTO huddle_inbox (recipient, message_id) VALUES (?, ?)').run(chat, reply);
  db.prepare("INSERT INTO huddle_questions (huddle_id, asked_by, message_id, question, options, created_at) VALUES (?, 'persona', ?, 'Go?', '[]', 1)").run(
    `${chat}-huddle`,
    reply
  );
  db.prepare("INSERT INTO huddle_focus (thread_id, hat_id) VALUES (?, 'critic')").run(chat);
  db.prepare("INSERT INTO chat_hats (id, thread_id, name, initials, color, prompt, created_at) VALUES (?, ?, 'Hatched', 'H', 1, 'p', 1)").run(
    `${chat}-hat`,
    chat
  );
}

test('what the huddle exported comes back with the numbers of the app it came into', async () => {
  const source = open();
  seed(source, 't1');
  source.prepare("INSERT INTO hats (id, name, initials, color, prompt, created_at) VALUES ('mine', 'Mine', 'M', 1, 'p', 1)").run();
  source.prepare("INSERT INTO huddle_teams (id, name, hat_ids, created_at) VALUES ('team', 'Team', '[]', 1)").run();
  const exported = JSON.parse(JSON.stringify(await dataOn(source).rows.load()));

  const target = open();
  seed(target, 'other');
  const shift = { artifact: (id: number) => id + 1, comment: (id: number) => id + 2, links: (text: string) => text.replace('doc:1', 'doc:2') };
  await dataOn(target).rows.import(shiftExported(exported, shift), ['t1', 't1-critic']);

  const messages = all(target, "SELECT id, root_id, artifact_id, comment_id, body FROM huddle_messages WHERE huddle_id = 't1-huddle' ORDER BY id");
  assert.deepEqual(messages, [
    { id: ID_FLOOR, root_id: null, artifact_id: 2, comment_id: 3, body: '[[doc:2|Doc]]' },
    { id: ID_FLOOR + 1, root_id: ID_FLOOR, artifact_id: 2, comment_id: 3, body: '[[doc:2|Doc]]' }
  ]);
  assert.deepEqual(all(target, "SELECT message_id FROM huddle_inbox WHERE recipient = 't1'"), [{ message_id: ID_FLOOR + 1 }]);
  assert.deepEqual(all(target, "SELECT message_id FROM huddle_questions WHERE huddle_id = 't1-huddle'"), [{ message_id: ID_FLOOR + 1 }]);
  assert.equal(all(target, "SELECT 1 FROM hats WHERE id = 'mine'").length, 1);
  assert.equal(all(target, "SELECT 1 FROM huddle_focus WHERE thread_id = 't1'").length, 1);
  assert.deepEqual(all(target, 'PRAGMA foreign_key_check'), []);
});

test('an import of chats already here, or of chats it did not bring in, adds nothing', async () => {
  const source = open();
  seed(source, 't1');
  const exported = JSON.parse(JSON.stringify(await dataOn(source).rows.load()));
  const target = open();
  const identity = { artifact: (id: number) => id, comment: (id: number) => id, links: (text: string) => text };
  await dataOn(target).rows.import(shiftExported(exported, identity), []);
  assert.equal(all(target, 'SELECT 1 FROM huddles').length, 0);
  await dataOn(target).rows.import(shiftExported(exported, identity), ['t1']);
  await dataOn(target).rows.import(shiftExported(exported, identity), ['t1']);
  assert.equal(all(target, 'SELECT 1 FROM huddles').length, 1);
  assert.equal(all(target, 'SELECT 1 FROM huddle_messages').length, 2, 'a second import does not add the messages again');
});

test('a part that is not a huddle export is read as empty', async () => {
  const target = open();
  const identity = { artifact: (id: number) => id, comment: (id: number) => id, links: (text: string) => text };
  await dataOn(target).rows.import(shiftExported(null, identity), ['t1']);
  await dataOn(target).rows.import(shiftExported({ huddles: 'nope', messages: [1, 'a'] }, identity), ['t1']);
  assert.equal(all(target, 'SELECT 1 FROM huddles').length, 0);
});

test("a deleted chat takes its huddles, members' rows, hatched experts, focus and waiting messages with it", async () => {
  const db = open();
  seed(db, 't1');
  seed(db, 't2');
  await dataOn(db).rows.dropChat('t1');
  await dataOn(db).rows.dropChat('t1-critic');
  assert.deepEqual(all(db, 'SELECT id FROM huddles'), [{ id: 't2-huddle' }]);
  assert.deepEqual(all(db, 'SELECT thread_id FROM huddle_members'), [{ thread_id: 't2-critic' }]);
  assert.equal(all(db, 'SELECT 1 FROM huddle_messages').length, 2, 'the huddle took its messages with it');
  assert.equal(all(db, 'SELECT 1 FROM huddle_inbox').length, 1);
  assert.equal(all(db, 'SELECT 1 FROM chat_hats').length, 1);
  assert.equal(all(db, 'SELECT 1 FROM huddle_focus').length, 1);
});

test('the sweep at start removes what belongs to chats that are gone', async () => {
  const db = open();
  seed(db, 't1');
  seed(db, 't2');
  await dataOn(db).rows.sweep(['t2', 't2-critic']);
  assert.deepEqual(all(db, 'SELECT id FROM huddles'), [{ id: 't2-huddle' }]);
  assert.equal(all(db, 'SELECT 1 FROM huddle_members').length, 1);
});
