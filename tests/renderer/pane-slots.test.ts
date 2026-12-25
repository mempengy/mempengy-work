// The right pane of each split pane: open or closed, and its tabs, kept per pane and chat.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

const createStorage = () => {
  const stored = new Map<string, string>();

  return {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key)
  };
};

Object.assign(globalThis, { innerWidth: 1600, addEventListener: () => {}, localStorage: createStorage(), sessionStorage: createStorage() });

const { focusedPaneId, openPanes, paneFor } = await import('../../src/renderer/src/state/pane-workspace');
const { adoptPaneState, isPaneShown, setPane } = await import('../../src/renderer/src/layout');
const { adoptTabs, closeTabEverywhere, isTabOpenElsewhere, keyOf, layoutOf, openTab } = await import('../../src/renderer/src/tabs');

/** Puts chats in split panes, as the workspace does when it shows them. */
function show(panes: Record<string, string>) {
  openPanes.value = Object.entries(panes).map(([paneId, threadId]) => ({ paneId, threadId }));
  for (const [paneId, threadId] of Object.entries(panes)) {
    adoptPaneState(paneId, threadId);
    adoptTabs(paneId, threadId);
  }
}

const openKeys = (thread: string, paneId: string) => layoutOf(thread, paneId).open.map(keyOf);

beforeEach(() => {
  openPanes.value = [];
  focusedPaneId.value = null;
});

test('two panes on one chat open and close apart', () => {
  show({ left: 'plan', right: 'plan' });
  setPane('plan', true, 'left');
  assert.deepEqual([isPaneShown('plan', 'left'), isPaneShown('plan', 'right')], [true, false]);
});

test('a pane that goes back to a chat finds it as it left it', () => {
  show({ only: 'brief' });
  setPane('brief', true, 'only');
  show({ only: 'notes' });
  assert.equal(isPaneShown('notes', 'only'), false);
  show({ only: 'brief' });
  assert.equal(isPaneShown('brief', 'only'), true);
});

test('a new pane on a chat starts as the chat was last left, then goes its own way', () => {
  show({ first: 'draft' });
  setPane('draft', true, 'first');
  show({ first: 'draft', second: 'draft' });
  assert.equal(isPaneShown('draft', 'second'), true);
  setPane('draft', false, 'first');
  assert.equal(isPaneShown('draft', 'second'), true);
});

test('what names no pane goes to the focused pane on the chat, else the first', () => {
  show({ one: 'report', two: 'report', three: 'other' });
  focusedPaneId.value = 'two';
  assert.equal(paneFor('report'), 'two');
  setPane('report', true);
  assert.deepEqual([isPaneShown('report', 'one'), isPaneShown('report', 'two')], [false, true]);
  focusedPaneId.value = 'three';
  assert.equal(paneFor('report'), 'one');
});

test('each pane has its own tabs, and a page that is gone closes in all of them', () => {
  show({ left: 'research', right: 'research' });
  openTab('research', { kind: 'doc', id: 1 }, true, 'left');
  openTab('research', { kind: 'contrib:page', id: 'b_1' }, true, 'right');
  assert.deepEqual([openKeys('research', 'left'), openKeys('research', 'right')], [['doc:1'], ['contrib:page:b_1']]);
  assert.equal(isTabOpenElsewhere('research', 'contrib:page:b_1', 'left'), true);
  assert.equal(isTabOpenElsewhere('research', 'contrib:page:b_1', 'right'), false);
  openTab('research', { kind: 'contrib:page', id: 'b_1' }, true, 'left');
  closeTabEverywhere('research', 'contrib:page:b_1');
  assert.deepEqual([openKeys('research', 'left'), openKeys('research', 'right')], [['doc:1'], []]);
});

test('a pane new to a chat starts with the tabs it was last left with', () => {
  show({ left: 'launch' });
  openTab('launch', { kind: 'files' }, true, 'left');
  show({ left: 'launch', right: 'launch' });
  assert.deepEqual(openKeys('launch', 'right'), ['files']);
});
