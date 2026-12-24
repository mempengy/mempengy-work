// What a split pane keeps goes with it when it moves, stays with its chat, and is let go when the pane closes.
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

Object.assign(globalThis, {
  innerWidth: 1600,
  addEventListener: () => {},
  localStorage: createStorage(),
  sessionStorage: createStorage(),
  window: { pengy: { invoke: async () => undefined } }
});

const { focusedPaneId, newChatStarted, openPanes, readPaneState, writePaneState } = await import('../../src/renderer/src/state/pane-workspace');
const { adoptPaneState, isPaneShown, rightPaneWidthOf, setPane, setRightPaneWidth } = await import('../../src/renderer/src/layout');
const { adoptTabs, activateTab, keyOf, layoutOf, openTab, unreadTabs, isUnread } = await import('../../src/renderer/src/tabs');
const { changeNewChat, composerDraftOf, newChatIn, setComposerDraft } = await import('../../src/renderer/src/state/drafts');

/** Puts chats in split panes, as the workspace does when it shows them. */
function show(panes: Record<string, string | null>) {
  openPanes.value = Object.entries(panes).map(([paneId, threadId]) => ({ paneId, threadId }));
  for (const [paneId, threadId] of Object.entries(panes)) {
    adoptPaneState(paneId, threadId);
    adoptTabs(paneId, threadId);
  }
}

beforeEach(() => {
  openPanes.value = [];
  focusedPaneId.value = null;
});

test('text not sent stays with the chat it was typed in, and two panes keep their own', () => {
  setComposerDraft('left', 'alpha', 'half a thought');
  assert.equal(composerDraftOf('left', 'beta'), undefined);
  assert.equal(composerDraftOf('left', 'alpha'), 'half a thought');
  assert.equal(composerDraftOf('right', 'alpha'), undefined);
  setComposerDraft('left', 'alpha', '');
  assert.equal(composerDraftOf('left', 'alpha'), undefined);
});

test('a moved pane takes its tabs, right pane, width, new-chat picks and unsent text', () => {
  show({ before: 'plan' });
  setPane('plan', true, 'before');
  openTab('plan', { kind: 'doc', id: 7 }, true, 'before');
  setRightPaneWidth('before', 512);
  changeNewChat({ mode: 'code', projectId: 'p1' }, 'before');
  setComposerDraft('before', 'plan', 'still writing');

  const saved = JSON.parse(JSON.stringify(readPaneState('before'))); // as it reaches another window
  writePaneState('after', saved);
  show({ after: 'plan' });

  assert.equal(isPaneShown('plan', 'after'), true);
  assert.deepEqual(layoutOf('plan', 'after').open.map(keyOf), ['doc:7']);
  assert.equal(rightPaneWidthOf('after'), 512);
  assert.equal(newChatIn('after').projectId, 'p1');
  assert.equal(composerDraftOf('after', 'plan'), 'still writing');
});

test('what a closed pane kept is let go, but its unsent text waits for the next pane on the chat', () => {
  show({ gone: 'notes', kept: 'notes' });
  setComposerDraft('gone', 'notes', 'kept words');
  setRightPaneWidth('gone', 600);
  show({ kept: 'notes' });
  assert.equal(readPaneState('gone').newChat && (readPaneState('gone').newChat as { drafts: Record<string, string> }).drafts.notes, undefined);
  assert.equal(composerDraftOf('kept', 'notes'), 'kept words');
  setComposerDraft('kept', 'notes', 'kept words, and more');
  show({ kept: 'notes', later: 'notes' });
  assert.equal(composerDraftOf('later', 'notes'), undefined); // taken up by the pane that typed on
  assert.notEqual(readPaneState('gone').rightPane, undefined);
  assert.deepEqual((readPaneState('gone').rightPane as { width?: number }).width, undefined);
});

test('starting a new chat closes its right pane; going back to a pane that has one does not', () => {
  show({ fresh: null, other: 'brief' });
  setPane(null, true, 'fresh');
  focusedPaneId.value = 'other';
  focusedPaneId.value = 'fresh';
  assert.equal(isPaneShown(null, 'fresh'), true);
  newChatStarted.value = { paneId: 'fresh' };
  assert.equal(isPaneShown(null, 'fresh'), false);
});

test('a tab stays unread while another pane on the chat still has it open', () => {
  show({ left: 'report', right: 'report' });
  openTab('report', { kind: 'doc', id: 1 }, true, 'left');
  openTab('report', { kind: 'doc', id: 2 }, true, 'left');
  openTab('report', { kind: 'doc', id: 5 }, true, 'right');
  unreadTabs.value = { report: ['doc:1'] };
  openTab('report', { kind: 'doc', id: 3 }, true, 'right');
  assert.equal(isUnread('report', 'doc:1'), true);
  activateTab('report', 'doc:1', 'left');
  assert.equal(isUnread('report', 'doc:1'), false);
});

test('text in a pane that moved is not left behind as well', () => {
  show({ source: 'draft-chat' });
  setComposerDraft('source', 'draft-chat', 'moving words');
  writePaneState('target', JSON.parse(JSON.stringify(readPaneState('source'))));
  show({ target: 'draft-chat' });
  show({ target: 'draft-chat', third: 'draft-chat' });
  assert.equal(composerDraftOf('third', 'draft-chat'), undefined);
  assert.equal(composerDraftOf('target', 'draft-chat'), 'moving words');
});
