// Split panes side by side: each keeps its own new-chat picks and its own back and forward.
import { beforeEach, test } from 'node:test';
import { deferred } from '../support/deferred';
import assert from 'node:assert/strict';
import { encodePlaceId } from '@mempengy/shared/place-id';
import type { PublicSettings, ThreadRow, WorkspaceTree } from '@mempengy/shared/ipc';

const bridge = { surface: 'electron' as const, invoke: async (_channel: string, ..._args: unknown[]): Promise<unknown> => undefined };
Object.assign(globalThis, {
  innerWidth: 1600,
  requestIdleCallback: () => 1,
  addEventListener: () => {},
  removeEventListener: () => {},
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  window: { pengy: bridge }
});

const { focusedPaneId } = await import('@mempengy/ui/state/pane-workspace');
const { activeId, allThreads, appMode, showTree, placeFilter, activeWorkspaceId, places, fullTree, mergeTree, refreshPlaces, beginPaging } =
  await import('@mempengy/ui/state/library');
const { changeNewChat, dropMissingProjects, newChatIn, resetNewChat, startNewChat } = await import('@mempengy/ui/state/drafts');
const { enterPane, selectThread, switchPlace, switchWorkspace, goBack, goForward } = await import('@mempengy/ui/state/navigation');
const { historyState, resetNav } = await import('@mempengy/ui/history');

const { api, currentPlace } = await import('@mempengy/ui/api');
const { createSettingsScope } = await import('@mempengy/ui/state/settings-scope');
const { settings } = await import('@mempengy/ui/state/settings');
const { createWorkspace, createProject, renameWorkspace } = await import('@mempengy/ui/state/projects');

const workspace = (id: string) => ({ id, name: id, createdAt: 1 });
const thread = (id: string, mode: string) => ({ id, mode, projectId: null, workspaceId: 'home' }) as unknown as ThreadRow;

beforeEach(() => {
  appMode.value = 'work';
  placeFilter.value = null;
  currentPlace.value = null;
  settings.value = null;
  places.value = [];
  activeWorkspaceId.value = 'home';
  activeId.value = null;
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
  const { addFiles, pendingOf } = await import('@mempengy/ui/attachments');
  const { materializeDraftThread } = await import('@mempengy/ui/state/chats');
  const { findTitles } = await import('@mempengy/ui/components/search-found');
  const calls: string[] = [];
  const id = encodePlaceId({ placeId: 'cloud', id: 'chat' });
  const attachmentId = encodePlaceId({ placeId: 'cloud', id: 'file' });
  context.mock.method(bridge, 'invoke', async (channel: string, ...args: unknown[]) => {
    if (channel === 'threads:list' || channel === 'places:list') {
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
  const { paneFor, openPanes } = await import('@mempengy/ui/state/pane-workspace');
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

test('projectless drafts keep their workspace through pane focus, history and submission', async (context) => {
  const { materializeDraftThread } = await import('@mempengy/ui/state/chats');
  showTree({ workspaces: [workspace('home'), workspace('other')], projects: [] });
  focusedPaneId.value = 'left';
  await enterPane(null);
  resetNav({ kind: 'draft', mode: 'work', projectId: null, placeId: null, workspaceId: 'home' });
  await switchWorkspace('other');
  assert.equal(historyState.value.entries.length, 2);
  await goBack();
  assert.equal(activeWorkspaceId.value, 'home');
  await goForward();
  assert.equal(activeWorkspaceId.value, 'other');
  focusedPaneId.value = 'right';
  await enterPane(null);
  assert.equal(activeWorkspaceId.value, 'home');
  focusedPaneId.value = 'left';
  await enterPane(null);
  assert.equal(activeWorkspaceId.value, 'other');
  const created = { ...thread('created', 'work'), workspaceId: 'other' };
  const requests: unknown[][] = [];
  context.mock.method(bridge, 'invoke', async (channel: string, ...args: unknown[]) => {
    if (channel === 'threads:create') {
      requests.push(args);

      return created;
    }

    if (channel === 'threads:list') {
      return [created];
    }
  });
  await materializeDraftThread();
  assert.deepEqual(requests, [[undefined, null, 'other', 'work', false]]);
});

test('materializeDraftThread runs onBeforeActivate before activeId changes and without waiting on project activation', async (context) => {
  const { materializeDraftThread } = await import('@mempengy/ui/state/chats');
  const created = { ...thread('atomic-chat', 'work'), workspaceId: 'home' };
  const events: string[] = [];
  context.mock.method(bridge, 'invoke', async (channel: string) => {
    events.push(channel);
    if (channel === 'threads:create') {
      return created;
    }

    if (channel === 'threads:list') {
      return [created];
    }

    return undefined;
  });

  focusedPaneId.value = 'left';
  activeId.value = null;
  await materializeDraftThread('hi', (threadId) => {
    events.push(`beforeActivate:${threadId}:active=${String(activeId.peek())}`);
  });

  assert.equal(activeId.value, 'atomic-chat');
  assert.deepEqual(events, ['threads:create', 'threads:list', 'beforeActivate:atomic-chat:active=null', 'projects:activate']);
});

test('explicit local calls and a settings session keep their destination across navigation', async (context) => {
  const requests: unknown[][] = [];
  const cloudSettings = { activeModel: 'cloud-model', workspace: '/cloud' } as PublicSettings;
  const localSettings = { activeModel: 'local-model', workspace: '/local' } as PublicSettings;
  context.mock.method(bridge, 'invoke', async (channel: string, ...args: unknown[]) => {
    requests.push([channel, ...args]);

    return channel === 'places:invoke' ? cloudSettings : localSettings;
  });
  currentPlace.value = 'cloud';
  settings.value = cloudSettings;
  await api.usage.chat('local-thread');
  await api.instructions.project({ kind: 'thread', threadId: 'local-thread' });
  const session = createSettingsScope(null, localSettings, 'local-project');
  await session.updateSettings({ activeModel: 'local-model' });
  assert.equal(currentPlace.value, 'cloud');
  assert.equal(settings.value, cloudSettings);
  const pending = session.updateSettings({ activeModel: 'local-model' });
  currentPlace.value = 'other';
  const other = { ...cloudSettings, workspace: '/other' };
  settings.value = other;
  await pending;
  assert.equal(settings.value, other);
  assert.equal(currentPlace.value, 'other');
  assert.deepEqual(
    requests.map(([channel]) => channel),
    ['usage:chat', 'instructions:project', 'settings:update', 'settings:update']
  );
});

test('creation uses the returned identity even with unseen records in the same response', async (context) => {
  const tree = {
    workspaces: [{ id: 'home' }, { id: 'concurrent' }, { id: 'mine' }],
    projects: [
      { id: 'unrelated', workspaceId: 'mine', folderPath: null, mode: 'work' },
      { id: 'created', workspaceId: 'mine', folderPath: null, mode: 'work' }
    ]
  };
  context.mock.method(bridge, 'invoke', async (channel: string) => {
    if (channel === 'workspaces:create') {
      return { ...tree, createdId: 'mine' };
    }

    if (channel === 'projects:create') {
      return { ...tree, createdId: 'created' };
    }
  });
  focusedPaneId.value = 'left';
  assert.equal(await createWorkspace('Mine', null), true);
  assert.equal(activeWorkspaceId.value, 'mine');
  assert.equal(newChatIn('left').workspaceId, 'mine');
  const project = await createProject('mine', 'Project');
  assert.equal(project?.id, 'created');
});

test('a missing host or refused workspace mutation never reports successful submission', async (context) => {
  const requests: string[] = [];
  context.mock.method(bridge, 'invoke', async (channel: string) => {
    requests.push(channel);
    throw new Error('Refused');
  });
  assert.equal(await createWorkspace('Gone', 'missing-cloud'), false);
  assert.deepEqual(requests, []);
  assert.equal(await createWorkspace('Local', null), false);
  assert.equal(await renameWorkspace('home', 'Renamed'), false);
  assert.deepEqual(requests, ['workspaces:create', 'workspaces:rename']);
  assert.equal(activeWorkspaceId.value, 'home');
});

test('failed refreshes preserve mutations and an empty remote tree clears only that host', async (context) => {
  const remote = encodePlaceId({ placeId: 'cloud', id: 'remote' });
  const oldTree = { workspaces: [workspace(remote)], projects: [] };
  const updated = { workspaces: [{ ...workspace(remote), name: 'Updated' }], projects: [] };
  let result: unknown = { placeId: 'cloud', tree: oldTree, threads: [] };
  context.mock.method(bridge, 'invoke', async (channel: string) => (channel === 'places:list' ? [{ id: 'cloud' }] : [result]));
  await refreshPlaces();
  showTree(mergeTree('cloud', updated));
  result = { placeId: 'cloud', error: 'Offline' };
  await refreshPlaces();
  assert.equal(fullTree.value.workspaces.find((workspace) => workspace.id === remote)?.name, 'Updated');
  result = { placeId: 'cloud', tree: { workspaces: [], projects: [] }, threads: [] };
  await refreshPlaces();
  assert.deepEqual(
    fullTree.value.workspaces.map((workspace) => workspace.id),
    ['home']
  );
  assert.equal(fullTree.value.projects.length, 1);
});

test('a refresh already in flight cannot overwrite a newer host tree', async (context) => {
  const remote = encodePlaceId({ placeId: 'cloud', id: 'remote' });
  const response = deferred<unknown>();
  const requested = deferred<void>();
  context.mock.method(bridge, 'invoke', async (channel: string) => {
    if (channel === 'places:list') {
      return [{ id: 'cloud' }];
    }

    requested.resolve();

    return response.promise;
  });
  const pending = refreshPlaces();
  await requested.promise;
  showTree(mergeTree('cloud', { workspaces: [workspace(remote)], projects: [] }));
  response.resolve([{ placeId: 'cloud', tree: { workspaces: [], projects: [] }, threads: [] }]);
  await pending;
  assert.equal(
    fullTree.value.workspaces.some((item) => item.id === remote),
    true
  );
});

test('a settings response cannot restore the folder of a project that lost focus', async (context) => {
  const response = deferred<PublicSettings>();
  context.mock.method(bridge, 'invoke', async () => response.promise);
  const original = { activeModel: 'old', workspace: '/first' } as PublicSettings;
  settings.value = original;
  const session = createSettingsScope(null, original, 'first');
  const pending = session.updateSettings({ activeModel: 'new' });
  settings.value = { ...original, workspace: '/second' };
  response.resolve({ ...original, activeModel: 'new' });
  await pending;
  assert.equal(settings.value?.workspace, '/second');
  assert.equal(settings.value?.activeModel, 'new');
  assert.equal(session.projectId, 'first');
  assert.equal(session.settings.value?.workspace, '/first');
});

test('workspace selection completes local paging and counts dangling chats in the first workspace', async (context) => {
  const later = { ...thread('later', 'work'), workspaceId: 'other' };
  const dangling = { ...thread('dangling', 'work'), workspaceId: 'deleted' };
  const otherMode = { ...thread('code', 'code'), workspaceId: 'code-only' };
  context.mock.method(bridge, 'invoke', async (channel: string) => (channel === 'threads:list' ? [later, dangling, otherMode] : undefined));
  allThreads.value = [thread('plan', 'work')];
  showTree({ workspaces: [workspace('home'), workspace('other'), workspace('code-only')], projects: [] });
  focusedPaneId.value = 'left';
  await selectThread('plan');
  beginPaging();
  await switchWorkspace('other');
  assert.equal(activeId.value, 'plan');
  await selectThread('later');
  await switchWorkspace('home');
  // The open chat is in another workspace, so the view goes to a chat of the one picked.
  assert.equal(activeId.value, 'dangling');
  assert.equal(activeWorkspaceId.value, 'home');
  await switchWorkspace('code-only');
  assert.equal(activeId.value, null);
  assert.equal(activeWorkspaceId.value, 'code-only');
});

/** One cloud with one workspace and the given chats; deleting a chat takes it out of what the cloud reports. */
function connectCloud(context: { mock: { method: (...args: never[]) => unknown } }, chatIds: string[]) {
  const cloudWorkspace = encodePlaceId({ placeId: 'cloud', id: 'space' });
  const cloudChats = chatIds.map((chatId) => ({
    ...thread(encodePlaceId({ placeId: 'cloud', id: chatId }), 'work'),
    workspaceId: cloudWorkspace
  }));
  const tree = { workspaces: [workspace(cloudWorkspace)], projects: [] } as unknown as WorkspaceTree;
  (context.mock.method as (object: unknown, name: string, implementation: unknown) => unknown)(
    bridge,
    'invoke',
    async (channel: string, ...args: unknown[]) => {
      if (channel === 'places:list') {
        return [{ id: 'cloud' }];
      }

      if (channel === 'places:libraries') {
        return [{ placeId: 'cloud', tree, threads: [...cloudChats] }];
      }

      if (channel === 'places:library') {
        return { placeId: 'cloud', tree, threads: [...cloudChats] };
      }

      if (channel === 'threads:list') {
        return [];
      }

      if (channel === 'threads:delete' || (channel === 'places:invoke' && args[1] === 'threads:delete')) {
        const deletedId = String(channel === 'threads:delete' ? args[0] : args[2]);
        const index = cloudChats.findIndex((chat) => chat.id === deletedId || chat.id.endsWith(`:${deletedId}`));
        if (index >= 0) {
          cloudChats.splice(index, 1);
        }
      }

      return undefined;
    }
  );
  places.value = [{ id: 'cloud' }] as never;
  allThreads.value = [...allThreads.value, ...cloudChats];
  showTree({ workspaces: [...fullTree.value.workspaces, workspace(cloudWorkspace)], projects: fullTree.value.projects } as unknown as WorkspaceTree);

  return { cloudWorkspace, cloudChats };
}

test('deleting the last chat of a cloud stays on that cloud with a draft', async (context) => {
  const { removeThread } = await import('@mempengy/ui/state/chats');
  const { cloudWorkspace, cloudChats } = connectCloud(context, ['only']);
  focusedPaneId.value = 'left';
  await selectThread(cloudChats[0].id);
  assert.equal(currentPlace.value, 'cloud');
  await removeThread(cloudChats[0].id);
  assert.equal(activeId.value, null);
  assert.equal(currentPlace.value, 'cloud');
  assert.equal(placeFilter.value, 'cloud');
  assert.equal(activeWorkspaceId.value, cloudWorkspace);
});

test('deleting a cloud chat with siblings opens a sibling, not a local chat', async (context) => {
  const { removeThread } = await import('@mempengy/ui/state/chats');
  const { cloudChats } = connectCloud(context, ['first', 'second']);
  const [first, second] = [cloudChats[0].id, cloudChats[1].id];
  focusedPaneId.value = 'left';
  await selectThread(first);
  await removeThread(first);
  assert.equal(activeId.value, second);
  assert.equal(currentPlace.value, 'cloud');
});

test('switching workspace with a chat open moves the host and the project too', async (context) => {
  const { cloudWorkspace, cloudChats } = connectCloud(context, ['one']);
  focusedPaneId.value = 'left';
  await selectThread('plan');
  assert.equal(currentPlace.value, null);
  await switchWorkspace(cloudWorkspace);
  assert.equal(activeId.value, cloudChats[0].id);
  assert.equal(currentPlace.value, 'cloud');
  assert.equal(placeFilter.value, 'cloud');
});

test('removing the cloud the user is on lands on this computer', async (context) => {
  const { cloudChats } = connectCloud(context, ['one']);
  focusedPaneId.value = 'left';
  await selectThread(cloudChats[0].id);
  context.mock.method(bridge, 'invoke', async (channel: string) => (channel === 'places:list' || channel === 'threads:list' ? [] : undefined));
  await refreshPlaces();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(currentPlace.value, null);
  assert.equal(placeFilter.value, null);
});

test('launching with a cloud workspace active keeps it while the cloud has not loaded', async () => {
  const { syncWorkspaceSelection } = await import('@mempengy/ui/state/projects');
  const cloudWorkspace = encodePlaceId({ placeId: 'cloud', id: 'space' });
  places.value = [{ id: 'cloud' }] as never;
  placeFilter.value = 'cloud';
  activeWorkspaceId.value = cloudWorkspace;
  syncWorkspaceSelection({ workspaces: [workspace('home')], projects: [] } as unknown as WorkspaceTree);
  assert.equal(activeWorkspaceId.value, cloudWorkspace);
});

test('launching with a cloud workspace active goes back to it once the cloud has loaded', async (context) => {
  const { initState } = await import('@mempengy/ui/state/start');
  const cloudWorkspace = encodePlaceId({ placeId: 'cloud-startup', id: 'space' });
  const saved = new Map<string, string>([
    ['pengy.activeWorkspaceId', cloudWorkspace],
    ['pengy.activePlace', 'cloud-startup'],
    ['pengy.draftPlaceId', 'cloud-startup']
  ]);
  const storage = globalThis.localStorage as unknown as { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void };
  context.mock.method(storage, 'getItem', (key: string) => saved.get(key) ?? null);
  context.mock.method(storage, 'setItem', (key: string, value: string) => void saved.set(key, value));
  const cloudLibrary = deferred<unknown>();
  Object.assign(bridge, {
    initialLibrary: async () => ({ tree: { workspaces: [workspace('home')], projects: [] }, page: { rows: [], more: false } })
  });
  context.mock.method(bridge, 'invoke', async (channel: string) => {
    if (channel === 'places:list') {
      return [{ id: 'cloud-startup', capabilities: [] }];
    }

    return channel === 'places:libraries' ? cloudLibrary.promise : undefined;
  });
  placeFilter.value = 'cloud-startup';
  await initState(() => {});
  // Until the cloud answers, its workspace can't be shown, but it is not forgotten either.
  assert.equal(saved.get('pengy.activeWorkspaceId'), cloudWorkspace);
  cloudLibrary.resolve([{ placeId: 'cloud-startup', tree: { workspaces: [workspace(cloudWorkspace)], projects: [] }, threads: [] }]);
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }

  assert.equal(activeWorkspaceId.value, cloudWorkspace);
  assert.equal(newChatIn(focusedPaneId.value).workspaceId, cloudWorkspace);
  delete (bridge as { initialLibrary?: unknown }).initialLibrary;
});

test('when the open workspace goes away, its open project closes with it', async (context) => {
  const { syncWorkspaceSelection } = await import('@mempengy/ui/state/projects');
  const { activeProjectId } = await import('@mempengy/ui/state/library');
  context.mock.method(bridge, 'invoke', async () => undefined);
  activeProjectId.value = 'site';
  syncWorkspaceSelection({ workspaces: [workspace('other')], projects: [] } as unknown as WorkspaceTree);
  assert.deepEqual([activeWorkspaceId.value, activeProjectId.value], ['other', null]);
});

test('going back to a host shows its last settings at once, not none while they reload', async (context) => {
  const { moveTo } = await import('@mempengy/ui/state/library');
  const pendingActivation = deferred<unknown>();
  const cloudSettings = { onboarded: true, models: [] } as unknown as PublicSettings;
  const localSettings = { onboarded: true, models: [{ id: 'local' }] } as unknown as PublicSettings;
  context.mock.method(bridge, 'invoke', async () => pendingActivation.promise);
  places.value = [{ id: 'cloud-settings', capabilities: [] }] as never;
  settings.value = localSettings;
  void moveTo({ placeId: 'cloud-settings', workspaceId: null, projectId: null });
  // The cloud was never shown: nothing of this computer's stands in for its settings.
  assert.equal(settings.value, null);
  settings.value = cloudSettings;
  void moveTo({ placeId: null, workspaceId: 'home', projectId: null });
  assert.equal(settings.value, localSettings);
  void moveTo({ placeId: 'cloud-settings', workspaceId: null, projectId: null });
  assert.equal(settings.value, cloudSettings);
});

test('a pane kept open while its cloud was away closes once the cloud says the chat is gone', async (context) => {
  const { connectOtherWindows } = await import('@mempengy/ui/state/chats');
  const { refreshPlace } = await import('@mempengy/ui/state/library');
  const { openPanes, setPaneThread } = await import('@mempengy/ui/state/pane-workspace');
  const cloudChat = encodePlaceId({ placeId: 'cloud-away', id: 'gone' });
  Object.assign(bridge, { on: () => () => {} });
  context.mock.method(bridge, 'invoke', async (channel: string) =>
    channel === 'places:library' ? { placeId: 'cloud-away', tree: { workspaces: [], projects: [] }, threads: [] } : undefined
  );
  const stop = connectOtherWindows();
  places.value = [{ id: 'cloud-away', capabilities: [] }] as never;
  focusedPaneId.value = 'left';
  setPaneThread('left', cloudChat);
  activeId.value = cloudChat;
  await refreshPlace('cloud-away');
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }

  assert.equal(
    openPanes.value.some(({ threadId }) => threadId === cloudChat),
    false
  );
  assert.notEqual(activeId.value, cloudChat);
  stop();
  delete (bridge as { on?: unknown }).on;
});

test('reloading with an unavailable cloud keeps the chat open in its pane', async (context) => {
  const { resumePanes } = await import('@mempengy/ui/state/start');
  const cloudChat = encodePlaceId({ placeId: 'cloud', id: 'chat' });
  context.mock.method(bridge, 'invoke', async () => undefined);
  places.value = [{ id: 'cloud' }] as never;
  focusedPaneId.value = 'left';
  activeId.value = cloudChat;
  await resumePanes();
  assert.equal(activeId.value, cloudChat);
});

test('a cloud settings change does not reload the settings of this computer', async (context) => {
  const { connectOtherWindows } = await import('@mempengy/ui/state/chats');
  type Listener = (payload: unknown, origin: { placeId: string | null }) => void;
  const listeners = new Map<string, Listener>();
  const calls: string[] = [];
  Object.assign(bridge, {
    on: (channel: string, listener: Listener) => {
      listeners.set(channel, listener);

      return () => listeners.delete(channel);
    }
  });
  context.mock.method(bridge, 'invoke', async (channel: string) => {
    calls.push(channel);

    return undefined;
  });
  const stop = connectOtherWindows();
  currentPlace.value = null;
  listeners.get('settings:changed')?.(null, { placeId: 'cloud' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, []);
  listeners.get('settings:changed')?.(null, { placeId: null });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['settings:get']);
  stop();
  delete (bridge as { on?: unknown }).on;
});

test('a local rename reads no cloud library', async (context) => {
  const { renameThread } = await import('@mempengy/ui/state/chats');
  const calls: string[] = [];
  context.mock.method(bridge, 'invoke', async (channel: string) => {
    calls.push(channel);

    return channel === 'threads:list' ? [thread('plan', 'work')] : undefined;
  });
  places.value = [{ id: 'cloud' }] as never;
  await renameThread('plan', 'A new title');
  assert.deepEqual(calls, ['threads:rename', 'threads:list']);
});

test('an unavailable cloud keeps its chats but marks them stale, until it answers again', async (context) => {
  const { placeStatus, refreshPlace } = await import('@mempengy/ui/state/library');
  const remote = encodePlaceId({ placeId: 'cloud', id: 'remote' });
  let reply: unknown = { placeId: 'cloud', error: 'Cloud is unavailable' };
  context.mock.method(bridge, 'invoke', async () => reply);
  places.value = [{ id: 'cloud' }] as never;
  placeStatus.value = {};
  allThreads.value = [thread(remote, 'work')];
  await refreshPlace('cloud');
  assert.equal(placeStatus.value.cloud, 'stale');
  assert.deepEqual(
    allThreads.value.map((row) => row.id),
    [remote]
  );
  placeStatus.value = { cloud: 'sign-in-required' };
  await refreshPlace('cloud');
  assert.equal(placeStatus.value.cloud, 'sign-in-required');
  placeStatus.value = { cloud: 'stale' };
  reply = { placeId: 'cloud', tree: { workspaces: [], projects: [] }, threads: [] };
  await refreshPlace('cloud');
  assert.equal(placeStatus.value.cloud, 'connected');
});
