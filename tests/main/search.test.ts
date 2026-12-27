import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TranscriptStore } from '@mempengy/core/transcript-store';
import { openStores } from '../support/stores';
import { HIT_START, matchesWords, splitSnippet } from '@mempengy/shared/search';

const say = (transcripts: TranscriptStore, id: string, text: string) => transcripts.appendEvent(id, { type: 'token', ns: [], text });

test('finds chats by what was said, by prefix, once per chat', async () => {
  const { threads: store, transcripts } = openStores();
  const first = (await store.create(null, 'm')).id;
  const second = (await store.create(null, 'm')).id;
  await transcripts.appendUser(first, 'How do I deploy the staging server?');
  await say(transcripts, first, 'Run the deployment script.');
  await transcripts.appendUser(second, 'Unrelated question about cooking');
  const hits = await transcripts.search('deplo');
  assert.deepEqual(
    hits.map((hit) => hit.threadId),
    [first]
  );
  assert.ok(hits[0].snippet.includes(HIT_START));
  assert.deepEqual(
    (await transcripts.search('staging serv')).map((hit) => hit.threadId),
    [first]
  );
  assert.deepEqual(await transcripts.search('   '), []);
  assert.deepEqual(await transcripts.search('"( OR *'), []);
});

test('ignores subagent output, tool events and side chats', async () => {
  const { threads: store, transcripts } = openStores();
  const first = (await store.create(null, 'm')).id;
  await transcripts.appendUser(first, 'hello');
  await transcripts.appendEvent(first, { type: 'token', ns: ['sub'], text: 'secretword' });
  assert.deepEqual(await transcripts.search('secretword'), []);
  const side = await store.clone(first, { title: 'Side' });
  await store.markSideChat(side.id, { type: 'chat', label: 'l', quote: 'q' });
  await transcripts.appendUser(side.id, 'sidechatonly');
  assert.deepEqual(await transcripts.search('sidechatonly'), []);
});

test('the index follows rewinds and deletes', async () => {
  const { threads: store, transcripts } = openStores();
  const first = (await store.create(null, 'm')).id;
  await transcripts.appendUser(first, 'first');
  await transcripts.appendUser(first, 'zebra');
  assert.equal((await transcripts.search('zebra')).length, 1);
  await transcripts.truncateFromItem(first, (await transcripts.userRow(first, 1))!.id);
  assert.equal((await transcripts.search('zebra')).length, 0);
  await transcripts.appendUser(first, 'giraffe');
  await store.delete(first);
  assert.equal((await transcripts.search('giraffe')).length, 0);
});

test('forks are searchable too', async () => {
  const { threads: store, transcripts } = openStores();
  const first = (await store.create(null, 'm')).id;
  await transcripts.appendUser(first, 'quokka');
  const fork = (await store.clone(first)).id;
  assert.equal((await transcripts.search('quokka')).length, 1, 'a clone is empty until the messages are copied');
  await transcripts.copy(first, fork);
  assert.equal((await transcripts.search('quokka')).length, 2);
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
