// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHistory, pruneHistoryThread, pushHistory, replaceHistory, resetHistory, stepHistory, type NavEntry } from '../../src/renderer/src/history';

const thread = (threadId: string, mode: 'work' | 'code' = 'work'): NavEntry => ({ kind: 'thread', threadId, mode });
const draft = (projectId: string | null = null, mode: 'work' | 'code' = 'work'): NavEntry => ({ kind: 'draft', mode, projectId });
const plugins = (): NavEntry => ({ kind: 'plugins' });

test('push appends entries, suppresses consecutive duplicates, and truncates forward history', () => {
  let h = resetHistory(thread('t1'));
  h = pushHistory(h, thread('t1')); // duplicate ignored
  assert.equal(h.entries.length, 1);
  assert.equal(h.index, 0);

  h = pushHistory(h, thread('t2'));
  h = pushHistory(h, plugins());
  assert.equal(h.entries.length, 3);
  assert.equal(h.index, 2);

  // Step back to t2, then push t3 -> plugins forward entry is dropped.
  const back = stepHistory(h, -1);
  assert.deepEqual(back.entry, thread('t2'));
  h = pushHistory(back.state, thread('t3'));
  assert.deepEqual(h.entries, [thread('t1'), thread('t2'), thread('t3')]);
  assert.equal(h.index, 2);
});

test('replace swaps draft in-place when materialized and collapses adjacent duplicates', () => {
  let h = resetHistory(thread('t1'));
  h = pushHistory(h, draft('p1'));
  h = replaceHistory(h, thread('t2'));
  assert.deepEqual(h.entries, [thread('t1'), thread('t2')]);
  assert.equal(h.index, 1);

  const back = stepHistory(h, -1);
  assert.deepEqual(back.entry, thread('t1'));

  // Replacing with an entry identical to the previous one collapses adjacent duplicates.
  const dup = replaceHistory(h, thread('t1'));
  assert.deepEqual(dup.entries, [thread('t1')]);
  assert.equal(dup.index, 0);
});

test('prune removes deleted threads, collapses adjacent duplicates, and adjusts index', () => {
  let h = resetHistory(thread('t1'));
  h = pushHistory(h, thread('t2'));
  h = pushHistory(h, thread('t1'));
  h = pushHistory(h, plugins());
  assert.equal(h.index, 3);

  // Deleting t2 leaves [t1, t1, plugins] -> collapsed to [t1, plugins], index stays on plugins.
  h = pruneHistoryThread(h, 't2');
  assert.deepEqual(h.entries, [thread('t1'), plugins()]);
  assert.equal(h.index, 1);

  // Deleting the only thread leaves empty history.
  const single = pruneHistoryThread(resetHistory(thread('only')), 'only');
  assert.deepEqual(single, createHistory());
});

test('step skips stale entries and trims dead ends', () => {
  let h = resetHistory(thread('t1'));
  h = pushHistory(h, thread('deleted'));
  h = pushHistory(h, thread('t3'));

  const alive = new Set(['t1', 't3']);
  const isValid = (e: NavEntry) => e.kind !== 'thread' || alive.has(e.threadId);

  // Stepping back from t3 skips deleted and lands on t1, splicing deleted out.
  const back = stepHistory(h, -1, isValid);
  assert.deepEqual(back.entry, thread('t1'));
  assert.deepEqual(back.state.entries, [thread('t1'), thread('t3')]);
  assert.equal(back.state.index, 0);

  // Forward now lands cleanly on t3.
  const fwd = stepHistory(back.state, 1, isValid);
  assert.deepEqual(fwd.entry, thread('t3'));
  assert.equal(fwd.state.index, 1);

  // If no valid earlier entry exists, back returns null and trims the dead prefix.
  const dead = pushHistory(resetHistory(thread('gone')), plugins());
  const res = stepHistory(dead, -1, isValid);
  assert.equal(res.entry, null);
  assert.deepEqual(res.state.entries, [plugins()]);
  assert.equal(res.state.index, 0);
});

test('push enforces history limit', () => {
  let h = createHistory();
  for (let i = 0; i < 10; i++) {
    h = pushHistory(h, thread(`t${i}`), 5);
  }

  assert.equal(h.entries.length, 5);
  assert.equal(h.index, 4);
  assert.deepEqual(h.entries[0], thread('t5'));
  assert.deepEqual(h.entries[4], thread('t9'));
});
