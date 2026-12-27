import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  activateTab,
  addWritten,
  closeTab,
  isUnread,
  keyOf,
  layoutOf,
  moved,
  openTab,
  reopened,
  emptyLayout,
  type Layout,
  type Tab
} from '../../src/renderer/src/tabs';

test('a tab with an id is one per kind and id; one without is one per kind', () => {
  const tabs: Tab[] = [
    { kind: 'doc', id: 3 },
    { kind: 'contrib:huddle.expert', id: 't1' },
    { kind: 'sideChat', id: 't1' },
    { kind: 'files' },
    { kind: 'contrib:huddle.facilitator' },
    { kind: 'contrib:huddle' }
  ];
  assert.deepEqual(tabs.map(keyOf), ['doc:3', 'contrib:huddle.expert:t1', 'sideChat:t1', 'files', 'contrib:huddle.facilitator', 'contrib:huddle']);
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
  const layout: Layout = { ...emptyLayout(), closed: [{ kind: 'contrib:huddle' }, { kind: 'files' }] };
  const next = reopened(layout, (tab) => tab.kind !== 'contrib:huddle');
  assert.deepEqual(next.open.map(keyOf), ['files']);
  assert.deepEqual(next.closed.map(keyOf), ['contrib:huddle']);
  assert.equal(
    reopened(next, (tab) => tab.kind !== 'contrib:huddle'),
    next
  );
});

test('a written artifact does not take the user off the tab on screen', () => {
  openTab('reading', { kind: 'doc', id: 1 });
  assert.equal(addWritten('reading', [{ kind: 'doc', id: 2 }], true), false, 'the pane is left alone');
  assert.equal(layoutOf('reading').active, 'doc:1');
  assert.deepEqual(layoutOf('reading').open.map(keyOf), ['doc:1', 'doc:2']);
  assert.equal(isUnread('reading', 'doc:2'), true);

  activateTab('reading', 'doc:2');
  assert.equal(isUnread('reading', 'doc:2'), false, 'seen once it is the active tab');
});

test('writing the artifact on screen marks nothing', () => {
  openTab('same', { kind: 'doc', id: 1 });
  addWritten('same', [{ kind: 'doc', id: 1 }], true);
  assert.equal(isUnread('same', 'doc:1'), false);
});

test('with the pane closed or empty, the newest written artifact takes focus', () => {
  openTab('closed', { kind: 'files' });
  const written: Tab[] = [
    { kind: 'doc', id: 1 },
    { kind: 'doc', id: 2 }
  ];
  assert.equal(addWritten('closed', written, false), true);
  assert.equal(layoutOf('closed').active, 'doc:2');
  assert.equal(isUnread('closed', 'doc:1'), true);
  assert.equal(isUnread('closed', 'doc:2'), false);

  assert.equal(addWritten('empty', written, true), true);
  assert.equal(layoutOf('empty').active, 'doc:2');
});

test('closing an unread tab forgets that it was unread', () => {
  openTab('dismissed', { kind: 'files' });
  addWritten('dismissed', [{ kind: 'doc', id: 1 }], true);
  closeTab('dismissed', 'doc:1');
  assert.equal(isUnread('dismissed', 'doc:1'), false);
});
