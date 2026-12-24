// Split panes side by side: each keeps its own new-chat picks and its own back and forward.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ThreadRow, WorkspaceTree } from '../../src/shared/ipc';

(globalThis as { window?: unknown }).window = { pengy: { invoke: async () => undefined } };

const { focusedPaneId } = await import('../../src/renderer/src/state/pane-workspace');
const { activeId, allThreads, appMode, showTree } = await import('../../src/renderer/src/state/library');
const { changeNewChat, dropMissingProjects, newChatIn, resetNewChat, startNewChat } = await import('../../src/renderer/src/state/drafts');
const { enterPane, selectThread } = await import('../../src/renderer/src/state/navigation');
const { historyState } = await import('../../src/renderer/src/history');

const thread = (id: string, mode: string) => ({ id, mode, projectId: null, workspaceId: 'home' }) as unknown as ThreadRow;

beforeEach(() => {
  appMode.value = 'work';
  allThreads.value = [thread('plan', 'work'), thread('brief', 'work'), thread('fix', 'code')];
  showTree({ workspaces: [{ id: 'home' }], projects: [{ id: 'site', mode: 'work', workspaceId: 'home' }] } as unknown as WorkspaceTree);
  resetNewChat('left');
  resetNewChat('right');
});

test('what is picked for one new chat is not picked for the other', () => {
  changeNewChat({ projectId: 'site', isPlanned: true }, 'left');
  assert.equal(newChatIn('left').projectId, 'site');
  assert.deepEqual([newChatIn('right').projectId, newChatIn('right').isPlanned], [null, false]);
});

test('a new chat keeps its mode when the window goes to the other one', () => {
  startNewChat('kept');
  appMode.value = 'code';
  assert.equal(newChatIn('kept').mode, 'work');
});

test('a deleted project is taken out of every new chat', () => {
  changeNewChat({ projectId: 'site' }, 'left');
  showTree({ workspaces: [], projects: [] });
  dropMissingProjects();
  assert.equal(newChatIn('left').projectId, null);
});

test('going to a pane takes the window to the mode of its chat', async () => {
  focusedPaneId.value = 'right';
  await enterPane('fix');
  assert.deepEqual([activeId.value, appMode.value], ['fix', 'code']);
});

test('each pane has its own back and forward', async () => {
  focusedPaneId.value = 'one';
  await enterPane('plan');
  await selectThread('brief');
  assert.equal(historyState.value.entries.length, 2);
  focusedPaneId.value = 'two';
  await enterPane('fix');
  assert.equal(historyState.value.entries.length, 1);
});

test('a chat open in two panes shows its browser page in the focused one, else the first', async () => {
  const { browserPaneOf, openPanes } = await import('../../src/renderer/src/state/pane-workspace');
  openPanes.value = [
    { paneId: 'one', threadId: 'plan' },
    { paneId: 'two', threadId: 'plan' },
    { paneId: 'three', threadId: 'brief' }
  ];
  focusedPaneId.value = 'two';
  assert.equal(browserPaneOf('plan'), 'two');
  focusedPaneId.value = 'three';
  assert.equal(browserPaneOf('plan'), 'one');
  openPanes.value = [];
});
