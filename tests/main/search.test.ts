import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ThreadStore } from '../../src/main/db';
import { HIT_START, matchesWords, splitSnippet } from '../../src/shared/search';

const say = (t: ThreadStore, id: string, text: string) => t.appendEvent(id, { type: 'token', ns: [], text });

test('finds chats by what was said, by prefix, once per chat', () => {
  const t = new ThreadStore(':memory:');
  const a = t.create(null, 'm').id;
  const b = t.create(null, 'm').id;
  t.appendUser(a, 'How do I deploy the staging server?');
  say(t, a, 'Run the deployment script.');
  t.appendUser(b, 'Unrelated question about cooking');
  const hits = t.search('deplo');
  assert.deepEqual(
    hits.map((h) => h.threadId),
    [a]
  );
  assert.ok(hits[0].snippet.includes(HIT_START));
  assert.deepEqual(
    t.search('staging serv').map((h) => h.threadId),
    [a]
  );
  assert.deepEqual(t.search('   '), []);
  assert.deepEqual(t.search('"( OR *'), []);
});

test('ignores subagent output, tool events and side chats', () => {
  const t = new ThreadStore(':memory:');
  const a = t.create(null, 'm').id;
  t.appendUser(a, 'hello');
  t.appendEvent(a, { type: 'token', ns: ['sub'], text: 'secretword' });
  assert.deepEqual(t.search('secretword'), []);
  const side = t.clone(a, undefined, 'Side', false);
  t.markSideChat(side.id, { type: 'chat', label: 'l', quote: 'q' });
  t.appendUser(side.id, 'sidechatonly');
  assert.deepEqual(t.search('sidechatonly'), []);
});

test('the index follows rewinds and deletes', () => {
  const t = new ThreadStore(':memory:');
  const a = t.create(null, 'm').id;
  t.appendUser(a, 'first');
  t.appendUser(a, 'zebra');
  assert.equal(t.search('zebra').length, 1);
  t.truncateFromItem(a, t.userRow(a, 1)!.id);
  assert.equal(t.search('zebra').length, 0);
  t.appendUser(a, 'giraffe');
  t.delete(a);
  assert.equal(t.search('giraffe').length, 0);
});

test('forks are searchable too', () => {
  const t = new ThreadStore(':memory:');
  const a = t.create(null, 'm').id;
  t.appendUser(a, 'quokka');
  assert.equal(t.clone(a).id !== a && t.search('quokka').length, 2);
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
