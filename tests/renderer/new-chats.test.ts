// Split panes side by side: each keeps its own new-chat picks and its own back and forward.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { encodePlaceId } from '../../src/shared/place-id';
import type { ThreadRow, WorkspaceTree } from '../../src/shared/ipc';

const bridge = { invoke: async (_channel: string, ..._args: unknown[]): Promise<unknown> => undefined };
Object.assign(globalThis, {
  innerWidth: 1600,
  addEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  window: { pengy: bridge }
});

const { focusedPaneId } = await import('../../src/renderer/src/state/pane-workspace');
const { activeId, allThreads, appMode, showTree, placeFilter } = await import('../../src/renderer/src/state/library');
const { changeNewChat, dropMissingProjects, newChatIn, resetNewChat, startNewChat } = await import('../../src/renderer/src/state/drafts');
const { enterPane, selectThread, switchPlace } = await import('../../src/renderer/src/state/navigation');
const { historyState } = await import('../../src/renderer/src/history');

const thread = (id: string, mode: string) => ({ id, mode, projectId: null, workspaceId: 'home' }) as unknown as ThreadRow;

beforeEach(() => {
  appMode.value = 'work';
  placeFilter.value = '';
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

test('switching places leaves the previous chat and keeps a projectless draft on its host', async () => {
  const { currentPlace } = await import('../../src/renderer/src/api');
  focusedPaneId.value = 'left';
  await selectThread('plan');
  await switchPlace('cloud');
  assert.equal(activeId.value, null);
  assert.equal(currentPlace.value, 'cloud');
  focusedPaneId.value = 'right';
  await enterPane('brief');
  assert.equal(currentPlace.value, null);
  focusedPaneId.value = 'left';
  await enterPane(null);
  assert.equal(currentPlace.value, 'cloud');
  assert.equal(placeFilter.value, 'cloud');
});

test('a projectless cloud draft uploads and creates on the same host before its workspace arrives', async (context) => {
  const { addFiles, pendingOf } = await import('../../src/renderer/src/attachments');
  const { materializeDraftThread } = await import('../../src/renderer/src/state/chats');
  const { findTitles } = await import('../../src/renderer/src/components/search-found');
  const calls: string[] = [];
  const id = encodePlaceId({ placeId: 'cloud', id: 'chat' });
  const attachmentId = encodePlaceId({ placeId: 'cloud', id: 'file' });
  context.mock.method(bridge, 'invoke', async (channel: string, ...args: unknown[]) => {
    if (channel === 'threads:list') {
      return [];
    }

    assert.equal(channel, 'places:invoke');
    assert.equal(args[0], 'cloud');
    calls.push(String(args[1]));
    if (args[1] === 'attachments:add') {
      return { id: attachmentId, kind: 'text', name: 'notes.txt' };
    }

    if (args[1] === 'threads:create') {
      return { ...thread(id, 'work'), workspaceId: null };
    }

    return [];
  });
  focusedPaneId.value = 'left';
  await switchPlace('cloud');
  await addFiles('left __new__', [new File(['hello'], 'notes.txt', { type: 'text/plain' })]);
  assert.equal(pendingOf('left __new__')[0].att.id, attachmentId);
  await findTitles('hello');
  const created = await materializeDraftThread();
  assert.equal(created?.id, id);
  assert.deepEqual(calls, ['projects:activate', 'attachments:add', 'threads:titles', 'threads:create', 'projects:activate']);
});

test('a chat open in two panes shows its browser page in the focused one, else the first', async () => {
  const { paneFor, openPanes } = await import('../../src/renderer/src/state/pane-workspace');
  openPanes.value = [
    { paneId: 'one', threadId: 'plan' },
    { paneId: 'two', threadId: 'plan' },
    { paneId: 'three', threadId: 'brief' }
  ];
  focusedPaneId.value = 'two';
  assert.equal(paneFor('plan'), 'two');
  focusedPaneId.value = 'three';
  assert.equal(paneFor('plan'), 'one');
  openPanes.value = [];
});
