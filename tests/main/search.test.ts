import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TranscriptStore } from '../../src/main/transcript-store';
import { openStores } from '../support/stores';
import { HIT_START, matchesWords, splitSnippet } from '../../src/shared/search';

const say = (transcripts: TranscriptStore, id: string, text: string) => transcripts.appendEvent(id, { type: 'token', ns: [], text });

test('finds chats by what was said, by prefix, once per chat', () => {
  const { threads: store, transcripts } = openStores();
  const first = store.create(null, 'm').id;
  const second = store.create(null, 'm').id;
  transcripts.appendUser(first, 'How do I deploy the staging server?');
  say(transcripts, first, 'Run the deployment script.');
  transcripts.appendUser(second, 'Unrelated question about cooking');
  const hits = transcripts.search('deplo');
  assert.deepEqual(
    hits.map((hit) => hit.threadId),
    [first]
  );
  assert.ok(hits[0].snippet.includes(HIT_START));
  assert.deepEqual(
    transcripts.search('staging serv').map((hit) => hit.threadId),
    [first]
  );
  assert.deepEqual(transcripts.search('   '), []);
  assert.deepEqual(transcripts.search('"( OR *'), []);
});

test('ignores subagent output, tool events and side chats', () => {
  const { threads: store, transcripts } = openStores();
  const first = store.create(null, 'm').id;
  transcripts.appendUser(first, 'hello');
  transcripts.appendEvent(first, { type: 'token', ns: ['sub'], text: 'secretword' });
  assert.deepEqual(transcripts.search('secretword'), []);
  const side = store.clone(first, { title: 'Side' });
  store.markSideChat(side.id, { type: 'chat', label: 'l', quote: 'q' });
  transcripts.appendUser(side.id, 'sidechatonly');
  assert.deepEqual(transcripts.search('sidechatonly'), []);
});

test('the index follows rewinds and deletes', () => {
  const { threads: store, transcripts } = openStores();
  const first = store.create(null, 'm').id;
  transcripts.appendUser(first, 'first');
  transcripts.appendUser(first, 'zebra');
  assert.equal(transcripts.search('zebra').length, 1);
  transcripts.truncateFromItem(first, transcripts.userRow(first, 1)!.id);
  assert.equal(transcripts.search('zebra').length, 0);
  transcripts.appendUser(first, 'giraffe');
  store.delete(first);
  assert.equal(transcripts.search('giraffe').length, 0);
});

test('forks are searchable too', () => {
  const { threads: store, transcripts } = openStores();
  const first = store.create(null, 'm').id;
  transcripts.appendUser(first, 'quokka');
  const fork = store.clone(first).id;
  assert.equal(transcripts.search('quokka').length, 1, 'a clone is empty until the messages are copied');
  transcripts.copy(first, fork);
  assert.equal(transcripts.search('quokka').length, 2);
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
