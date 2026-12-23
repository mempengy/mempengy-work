import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyOf, moved, reopened, emptyLayout, type Layout, type Tab } from '../../src/renderer/src/tabs';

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
    [{ kind: 'contrib:a' }, { kind: 'contrib:a', id: '1' }, { kind: 'contrib:a', id: undefined }].map((tab) => keyOf(tab as Tab)),
    ['contrib:a', 'contrib:a:1', 'contrib:a']
  );
});

test('moving a tab puts it before another, or last', () => {
  const layout: Layout = { ...emptyLayout(), open: [{ kind: 'files' }, { kind: 'doc', id: 1 }, { kind: 'doc', id: 2 }], active: 'files' };
  const order = (current: Layout) => current.open.map(keyOf);
  assert.deepEqual(order(moved(layout, 'doc:2', 'files')), ['doc:2', 'files', 'doc:1']);
  assert.deepEqual(order(moved(layout, 'files', null)), ['doc:1', 'doc:2', 'files']);
  assert.deepEqual(order(moved(layout, 'files', 'doc:2')), ['doc:1', 'files', 'doc:2']);
  assert.equal(moved(layout, 'doc:1', 'doc:2'), layout, 'already there: nothing changes');
  assert.equal(moved(layout, 'doc:2', null), layout, 'already last');
  assert.equal(moved(layout, 'doc:1', 'doc:1'), layout);
  assert.equal(moved(layout, 'nope', 'files'), layout);
  assert.equal(moved(layout, 'files', 'nope'), layout);
  assert.equal(moved(layout, 'files', null).active, 'files', 'the active tab stays');
});

test('reopening skips a tab that is not offered, and leaves it closed', () => {
  const layout: Layout = { ...emptyLayout(), closed: [{ kind: 'experts' }, { kind: 'files' }] };
  const next = reopened(layout, (tab) => tab.kind !== 'experts');
  assert.deepEqual(next.open.map(keyOf), ['files']);
  assert.deepEqual(next.closed.map(keyOf), ['experts']);
  assert.equal(
    reopened(next, (tab) => tab.kind !== 'experts'),
    next
  );
});
