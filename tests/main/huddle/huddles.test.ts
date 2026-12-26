import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../../src/main/migrations';
import { openStores } from '../../support/stores';
import { BUDGET_STEP_TOKENS, DEFAULT_BUDGET_TOKENS, PRESET_HATS } from '../../../contrib/huddle/common/hats';
import { newHuddleStore } from '../../support/huddle-db';

const [CRITIC, CFO, LEGAL] = PRESET_HATS;

async function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  for (const id of ['chat', 'other', 'mA', 'mB', 'mC', 'mD']) {
    db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES (?, 'T', 'm', 1, 1)").run(id);
  }

  return { db, store: newHuddleStore(db) };
}

test("a new huddle is running with the default budget, and is the chat's active one until it ends", async () => {
  const { store } = await setup();
  const huddle = store.create('chat', 'Review the price');
  assert.equal(huddle.status, 'running');
  assert.equal(huddle.budgetTokens, DEFAULT_BUDGET_TOKENS);
  assert.equal(huddle.goal, 'Review the price');
  assert.equal(store.active('chat')!.id, huddle.id);
  assert.equal(store.active('other'), undefined);
  store.end(huddle.id, 'Decided: ship it.');
  assert.equal(store.active('chat'), undefined);
  assert.equal(store.get(huddle.id)!.summary, 'Decided: ship it.');
  assert.equal(store.get(huddle.id)!.status, 'ended');
  assert.ok(store.get(huddle.id)!.endedAt !== null);
});

test('status and budget can be changed', async () => {
  const { store } = await setup();
  const huddle = store.create('chat', 'g');
  store.setStatus(huddle.id, 'paused');
  store.setBudget(huddle.id, DEFAULT_BUDGET_TOKENS + BUDGET_STEP_TOKENS);
  assert.equal(store.get(huddle.id)!.status, 'paused');
  assert.equal(store.get(huddle.id)!.budgetTokens, DEFAULT_BUDGET_TOKENS + BUDGET_STEP_TOKENS);
});

test('members join idle, are found by thread and by name, and removed ones leave the list', async () => {
  const { store } = await setup();
  const huddle = store.create('chat', 'g');
  const member = store.addMember(huddle.id, 'mA', CRITIC);
  store.addMember(huddle.id, 'mB', CFO);
  assert.equal(member.status, 'idle');
  assert.equal(member.name, 'Critic');
  assert.equal(store.member('mA')!.hatId, 'critic');
  assert.deepEqual(
    store.members(huddle.id).map((member) => member.name),
    ['Critic', 'CFO']
  );
  assert.equal(store.memberByName(huddle.id, 'cfo')!.threadId, 'mB');
  store.setMemberStatus('mA', 'removed');
  assert.deepEqual(
    store.members(huddle.id).map((member) => member.name),
    ['CFO']
  );
  assert.equal(store.memberByName(huddle.id, 'Critic'), undefined);
});

test('setMemberStatus keeps the note unless one is given', async () => {
  const { store } = await setup();
  const huddle = store.create('chat', 'g');
  store.addMember(huddle.id, 'mA', CRITIC);
  store.setMemberStatus('mA', 'done', 'Checked the total.');
  store.setMemberStatus('mA', 'idle');
  assert.equal(store.member('mA')!.note, 'Checked the total.');
  assert.equal(store.member('mA')!.status, 'idle');
});

test('a past member of an ended huddle in the same chat can be found again by its hat', async () => {
  const { store } = await setup();
  const first = store.create('chat', 'first');
  store.addMember(first.id, 'mA', LEGAL);
  store.end(first.id, '');
  assert.equal(store.pastMember('chat', 'legal')!.threadId, 'mA');
  assert.equal(store.pastMember('other', 'legal'), undefined);
  const second = store.create('chat', 'second');
  store.addMember(second.id, 'mB', LEGAL);
  store.end(second.id, '');
  assert.equal(store.pastMember('chat', 'legal')!.threadId, 'mB', 'the newest one');
  assert.equal(store.pastMember('chat', 'critic'), undefined);
});

test('messages queue for a recipient and are taken once, oldest first', async () => {
  const { store } = await setup();
  const huddle = store.create('chat', 'g');
  store.addMember(huddle.id, 'mA', CRITIC);
  const m1 = store.post({ huddleId: huddle.id, from: 'agent:mA', to: null, rootId: null, artifactId: null, quote: '', body: 'first', depth: 0 });
  const m2 = store.post({ huddleId: huddle.id, from: 'persona', to: 'mA', rootId: null, artifactId: null, quote: '', body: 'second', depth: 0 });
  store.queue('mA', m1.id);
  store.queue('mA', m2.id);
  assert.equal(store.hasInbox('mA'), true);
  assert.deepEqual(
    store.takeInbox('mA').map((message) => message.body),
    ['first', 'second']
  );
  assert.equal(store.hasInbox('mA'), false);
  assert.deepEqual(store.takeInbox('mA'), []);
});

test('a thread counts its first message and its replies', async () => {
  const { store } = await setup();
  const huddle = store.create('chat', 'g');
  const root = store.post({ huddleId: huddle.id, from: 'agent:mA', to: 'mB', rootId: null, artifactId: null, quote: '', body: 'q', depth: 0 });
  assert.equal(store.threadLength(root.id), 1);
  store.post({ huddleId: huddle.id, from: 'agent:mB', to: 'mA', rootId: root.id, artifactId: null, quote: '', body: 'a', depth: 1 });
  store.post({ huddleId: huddle.id, from: 'agent:mA', to: 'mB', rootId: root.id, artifactId: null, quote: '', body: 'b', depth: 2 });
  assert.equal(store.threadLength(root.id), 3);
});

test('a member resolves to its parent chat for documents, and stays out of the chat list and search', async () => {
  const { db, threads, transcripts } = openStores();
  const parent = (await threads.create(null, 'm', { title: 'Parent chat' }));
  const member = (await threads.create(null, 'm', { title: 'Critic', projectId: null, parentId: parent.id }));
  const store = newHuddleStore(db);
  const huddle = store.create(parent.id, 'Review');
  store.addMember(huddle.id, member.id, CRITIC);
  (await transcripts.appendEvent(member.id, { type: 'token', ns: [], text: 'pangolin notes' } as never));
  assert.equal(await threads.resourceThreadId(member.id), parent.id);
  assert.equal(await threads.resourceThreadId(parent.id), parent.id);
  const listed = (await threads.list()).map((thread) => thread.id);
  assert.ok(listed.includes(parent.id));
  assert.ok(!listed.includes(member.id));
  assert.ok(!(await transcripts.search('pangolin')).some((hit) => hit.threadId === member.id));
});
