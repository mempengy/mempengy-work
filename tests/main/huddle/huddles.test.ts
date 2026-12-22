import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../../../src/main/migrations';
import { HuddleStore } from '../../../src/main/huddle/store';
import { BUDGET_STEP_TOKENS, DEFAULT_BUDGET_TOKENS, PRESET_HATS } from '../../../src/shared/huddle/hats';

const [CRITIC, CFO, LEGAL] = PRESET_HATS;

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrateDatabase(db);
  for (const id of ['chat', 'other', 'mA', 'mB', 'mC', 'mD']) {
    db.prepare("INSERT INTO threads (id, title, model, created_at, updated_at) VALUES (?, 'T', 'm', 1, 1)").run(id);
  }

  return { db, store: new HuddleStore(db) };
}

test("a new huddle is running with the default budget, and is the chat's active one until it ends", () => {
  const { store } = setup();
  const h = store.create('chat', 'Review the price');
  assert.equal(h.status, 'running');
  assert.equal(h.budgetTokens, DEFAULT_BUDGET_TOKENS);
  assert.equal(h.goal, 'Review the price');
  assert.equal(store.active('chat')!.id, h.id);
  assert.equal(store.active('other'), undefined);
  store.end(h.id, 'Decided: ship it.');
  assert.equal(store.active('chat'), undefined);
  assert.equal(store.get(h.id)!.summary, 'Decided: ship it.');
  assert.equal(store.get(h.id)!.status, 'ended');
  assert.ok(store.get(h.id)!.endedAt !== null);
});

test('status and budget can be changed', () => {
  const { store } = setup();
  const h = store.create('chat', 'g');
  store.setStatus(h.id, 'paused');
  store.addBudget(h.id, BUDGET_STEP_TOKENS);
  assert.equal(store.get(h.id)!.status, 'paused');
  assert.equal(store.get(h.id)!.budgetTokens, DEFAULT_BUDGET_TOKENS + BUDGET_STEP_TOKENS);
});

test('members join idle, are found by thread and by name, and removed ones leave the list', () => {
  const { store } = setup();
  const h = store.create('chat', 'g');
  const m = store.addMember(h.id, 'mA', CRITIC);
  store.addMember(h.id, 'mB', CFO);
  assert.equal(m.status, 'idle');
  assert.equal(m.name, 'Critic');
  assert.equal(store.member('mA')!.hatId, 'critic');
  assert.deepEqual(
    store.members(h.id).map((x) => x.name),
    ['Critic', 'CFO']
  );
  assert.equal(store.memberByName(h.id, 'cfo')!.threadId, 'mB');
  store.setMemberStatus('mA', 'removed');
  assert.deepEqual(
    store.members(h.id).map((x) => x.name),
    ['CFO']
  );
  assert.equal(store.memberByName(h.id, 'Critic'), undefined);
});

test('setMemberStatus keeps the note unless one is given', () => {
  const { store } = setup();
  const h = store.create('chat', 'g');
  store.addMember(h.id, 'mA', CRITIC);
  store.setMemberStatus('mA', 'done', 'Checked the total.');
  store.setMemberStatus('mA', 'idle');
  assert.equal(store.member('mA')!.note, 'Checked the total.');
  assert.equal(store.member('mA')!.status, 'idle');
});

test('a past member of an ended huddle in the same chat can be found again by its hat', () => {
  const { store } = setup();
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

test('messages queue for a recipient and are taken once, oldest first', () => {
  const { store } = setup();
  const h = store.create('chat', 'g');
  store.addMember(h.id, 'mA', CRITIC);
  const m1 = store.post({ huddleId: h.id, from: 'member:mA', to: null, rootId: null, artifactId: null, quote: '', body: 'first', depth: 0 });
  const m2 = store.post({ huddleId: h.id, from: 'persona', to: 'mA', rootId: null, artifactId: null, quote: '', body: 'second', depth: 0 });
  store.queue('mA', m1.id);
  store.queue('mA', m2.id);
  assert.equal(store.hasInbox('mA'), true);
  assert.deepEqual(
    store.takeInbox('mA').map((m) => m.body),
    ['first', 'second']
  );
  assert.equal(store.hasInbox('mA'), false);
  assert.deepEqual(store.takeInbox('mA'), []);
});

test('a thread counts its first message and its replies', () => {
  const { store } = setup();
  const h = store.create('chat', 'g');
  const root = store.post({ huddleId: h.id, from: 'member:mA', to: 'mB', rootId: null, artifactId: null, quote: '', body: 'q', depth: 0 });
  assert.equal(store.threadLength(root.id), 1);
  store.post({ huddleId: h.id, from: 'member:mB', to: 'mA', rootId: root.id, artifactId: null, quote: '', body: 'a', depth: 1 });
  store.post({ huddleId: h.id, from: 'member:mA', to: 'mB', rootId: root.id, artifactId: null, quote: '', body: 'b', depth: 2 });
  assert.equal(store.threadLength(root.id), 3);
});

test('a member resolves to its parent chat for documents, and stays out of the chat list and search', async () => {
  const { ThreadStore } = await import('../../../src/main/db');
  const threads = new ThreadStore(':memory:');
  const parent = threads.create(null, 'm', 'Parent chat');
  const member = threads.create(null, 'm', 'Critic', null, parent.id);
  const store = new HuddleStore(threads.db);
  const h = store.create(parent.id, 'Review');
  store.addMember(h.id, member.id, CRITIC);
  threads.appendEvent(member.id, { type: 'token', ns: [], text: 'pangolin notes' } as never);
  assert.equal(threads.resourceThreadId(member.id), parent.id);
  assert.equal(threads.resourceThreadId(parent.id), parent.id);
  const listed = threads.list().map((t) => t.id);
  assert.ok(listed.includes(parent.id));
  assert.ok(!listed.includes(member.id));
  assert.ok(!threads.search('pangolin').some((hit) => hit.threadId === member.id));
});
