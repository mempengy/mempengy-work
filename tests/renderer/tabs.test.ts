import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyOf, moved, emptyLayout, type Layout, type Tab } from '../../src/renderer/src/tabs';

test('a tab with an id is one per kind and id; one without is one per kind', () => {
  const tabs: Tab[] = [
    { kind: 'doc', id: 3 },
    { kind: 'expertLog', id: 't1' },
    { kind: 'sideChat', id: 't1' },
    { kind: 'files' },
    { kind: 'facilitatorLog' },
    { kind: 'experts' }
  ];
  assert.deepEqual(tabs.map(keyOf), ['doc:3', 'expertLog:t1', 'sideChat:t1', 'files', 'facilitatorLog', 'experts']);
  assert.equal(new Set(tabs.map(keyOf)).size, tabs.length);
});

test("a contrib feature's tab is keyed like any other", () => {
  assert.deepEqual(
    [{ kind: 'contrib:a' }, { kind: 'contrib:a', id: '1' }, { kind: 'contrib:a', id: undefined }].map((t) => keyOf(t as Tab)),
    ['contrib:a', 'contrib:a:1', 'contrib:a']
  );
});

test('moving a tab puts it before another, or last', () => {
  const l: Layout = { ...emptyLayout(), open: [{ kind: 'files' }, { kind: 'doc', id: 1 }, { kind: 'doc', id: 2 }], active: 'files' };
  const order = (x: Layout) => x.open.map(keyOf);
  assert.deepEqual(order(moved(l, 'doc:2', 'files')), ['doc:2', 'files', 'doc:1']);
  assert.deepEqual(order(moved(l, 'files', null)), ['doc:1', 'doc:2', 'files']);
  assert.deepEqual(order(moved(l, 'files', 'doc:2')), ['doc:1', 'files', 'doc:2']);
  assert.equal(moved(l, 'doc:1', 'doc:2'), l, 'already there: nothing changes');
  assert.equal(moved(l, 'doc:2', null), l, 'already last');
  assert.equal(moved(l, 'doc:1', 'doc:1'), l);
  assert.equal(moved(l, 'nope', 'files'), l);
  assert.equal(moved(l, 'files', 'nope'), l);
  assert.equal(moved(l, 'files', null).active, 'files', 'the active tab stays');
});
