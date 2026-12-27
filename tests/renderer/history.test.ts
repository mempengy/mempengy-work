// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHistory, pruneHistoryThread, pushHistory, replaceHistory, resetHistory, stepHistory, type NavEntry } from '../../src/renderer/src/history';

const thread = (threadId: string, mode: 'work' | 'code' = 'work'): NavEntry => ({ kind: 'thread', threadId, mode });
const draft = (projectId: string | null = null, mode: 'work' | 'code' = 'work'): NavEntry => ({ kind: 'draft', mode, projectId });
const plugins = (): NavEntry => ({ kind: 'plugins' });

test('push appends entries, suppresses consecutive duplicates, and truncates forward history', () => {
  let history = resetHistory(thread('t1'));
  history = pushHistory(history, thread('t1')); // duplicate ignored
  assert.equal(history.entries.length, 1);
  assert.equal(history.index, 0);

  history = pushHistory(history, thread('t2'));
  history = pushHistory(history, plugins());
  assert.equal(history.entries.length, 3);
  assert.equal(history.index, 2);

  // Step back to t2, then push t3 -> plugins forward entry is dropped.
  const back = stepHistory(history, -1);
  assert.deepEqual(back.entry, thread('t2'));
  history = pushHistory(back.state, thread('t3'));
  assert.deepEqual(history.entries, [thread('t1'), thread('t2'), thread('t3')]);
  assert.equal(history.index, 2);
});

test('replace swaps draft in-place when materialized and collapses adjacent duplicates', () => {
  let history = resetHistory(thread('t1'));
  history = pushHistory(history, draft('p1'));
  history = replaceHistory(history, thread('t2'));
  assert.deepEqual(history.entries, [thread('t1'), thread('t2')]);
  assert.equal(history.index, 1);

  const back = stepHistory(history, -1);
  assert.deepEqual(back.entry, thread('t1'));

  // Replacing with an entry identical to the previous one collapses adjacent duplicates.
  const dup = replaceHistory(history, thread('t1'));
  assert.deepEqual(dup.entries, [thread('t1')]);
  assert.equal(dup.index, 0);
});

test('prune removes deleted threads, collapses adjacent duplicates, and adjusts index', () => {
  let history = resetHistory(thread('t1'));
  history = pushHistory(history, thread('t2'));
  history = pushHistory(history, thread('t1'));
  history = pushHistory(history, plugins());
  assert.equal(history.index, 3);

  // Deleting t2 leaves [t1, t1, plugins] -> collapsed to [t1, plugins], index stays on plugins.
  history = pruneHistoryThread(history, 't2');
  assert.deepEqual(history.entries, [thread('t1'), plugins()]);
  assert.equal(history.index, 1);

  // Deleting the only thread leaves empty history.
  const single = pruneHistoryThread(resetHistory(thread('only')), 'only');
  assert.deepEqual(single, createHistory());
});

test('step skips stale entries and trims dead ends', () => {
  let history = resetHistory(thread('t1'));
  history = pushHistory(history, thread('deleted'));
  history = pushHistory(history, thread('t3'));

  const alive = new Set(['t1', 't3']);
  const isValid = (e: NavEntry) => e.kind !== 'thread' || alive.has(e.threadId);

  // Stepping back from t3 skips deleted and lands on t1, splicing deleted out.
  const back = stepHistory(history, -1, isValid);
  assert.deepEqual(back.entry, thread('t1'));
  assert.deepEqual(back.state.entries, [thread('t1'), thread('t3')]);
  assert.equal(back.state.index, 0);

  // Forward now lands cleanly on t3.
  const fwd = stepHistory(back.state, 1, isValid);
  assert.deepEqual(fwd.entry, thread('t3'));
  assert.equal(fwd.state.index, 1);

  // If no valid earlier entry exists, back returns null and trims the dead prefix.
  const dead = pushHistory(resetHistory(thread('gone')), plugins());
  const result = stepHistory(dead, -1, isValid);
  assert.equal(result.entry, null);
  assert.deepEqual(result.state.entries, [plugins()]);
  assert.equal(result.state.index, 0);
});

test('push enforces history limit', () => {
  let history = createHistory();
  for (let i = 0; i < 10; i++) {
    history = pushHistory(history, thread(`t${i}`), 5);
  }

  assert.equal(history.entries.length, 5);
  assert.equal(history.index, 4);
  assert.deepEqual(history.entries[0], thread('t5'));
  assert.deepEqual(history.entries[4], thread('t9'));
});
