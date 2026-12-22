import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ThreadStore } from '../../src/main/db';
import { HIT_START, matchesWords, splitSnippet } from '../../src/shared/search';

const say = (store: ThreadStore, id: string, text: string) => store.appendEvent(id, { type: 'token', ns: [], text });

test('finds chats by what was said, by prefix, once per chat', () => {
  const store = new ThreadStore(':memory:');
  const first = store.create(null, 'm').id;
  const second = store.create(null, 'm').id;
  store.appendUser(first, 'How do I deploy the staging server?');
  say(store, first, 'Run the deployment script.');
  store.appendUser(second, 'Unrelated question about cooking');
  const hits = store.search('deplo');
  assert.deepEqual(
    hits.map((hit) => hit.threadId),
    [first]
  );
  assert.ok(hits[0].snippet.includes(HIT_START));
  assert.deepEqual(
    store.search('staging serv').map((hit) => hit.threadId),
    [first]
  );
  assert.deepEqual(store.search('   '), []);
  assert.deepEqual(store.search('"( OR *'), []);
});

test('ignores subagent output, tool events and side chats', () => {
  const store = new ThreadStore(':memory:');
  const first = store.create(null, 'm').id;
  store.appendUser(first, 'hello');
  store.appendEvent(first, { type: 'token', ns: ['sub'], text: 'secretword' });
  assert.deepEqual(store.search('secretword'), []);
  const side = store.clone(first, { title: 'Side', copyTranscript: false });
  store.markSideChat(side.id, { type: 'chat', label: 'l', quote: 'q' });
  store.appendUser(side.id, 'sidechatonly');
  assert.deepEqual(store.search('sidechatonly'), []);
});

test('the index follows rewinds and deletes', () => {
  const store = new ThreadStore(':memory:');
  const first = store.create(null, 'm').id;
  store.appendUser(first, 'first');
  store.appendUser(first, 'zebra');
  assert.equal(store.search('zebra').length, 1);
  store.truncateFromItem(first, store.userRow(first, 1)!.id);
  assert.equal(store.search('zebra').length, 0);
  store.appendUser(first, 'giraffe');
  store.delete(first);
  assert.equal(store.search('giraffe').length, 0);
});

test('forks are searchable too', () => {
  const store = new ThreadStore(':memory:');
  const first = store.create(null, 'm').id;
  store.appendUser(first, 'quokka');
  assert.equal(store.clone(first).id !== first && store.search('quokka').length, 2);
});

test('snippets split into plain and highlighted pieces; word matching is by prefix', () => {
  assert.deepEqual(splitSnippet(`a ${HIT_START}b${'\u0002'} c`), [
    { text: 'a ', hit: false },
    { text: 'b', hit: true },
    { text: ' c', hit: false }
  ]);
  assert.ok(matchesWords('Refactor the Café menu', 'caf men'));
  assert.ok(!matchesWords('Refactor', 'xyz'));
  assert.ok(!matchesWords('Refactor', ''));
});
