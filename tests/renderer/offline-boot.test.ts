import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PublicSettings, ThreadRow, WorkspaceTree } from '@mempengy/shared/ipc';

const storage = new Map<string, string>();
const session = new Map<string, string>();

const localTree = {
  workspaces: [{ id: 'local-ws', name: 'Workspace', createdAt: 1 }],
  projects: []
} as unknown as WorkspaceTree;

const localRows = [{ id: 'local-chat', mode: 'work', projectId: null, workspaceId: 'local-ws' }] as unknown as ThreadRow[];

const localSettings = {
  permissionMode: 'ask',
  providers: [],
  customProviders: [],
  profile: { personaName: 'Pengy' }
} as unknown as PublicSettings;

const bridge = {
  surface: 'electron' as const,
  initialLibrary: async () => ({ tree: localTree, page: { rows: localRows, more: false } }),
  invoke: async (_channel: string, ..._args: unknown[]): Promise<unknown> => undefined
};

Object.assign(globalThis, {
  innerWidth: 1600,
  requestIdleCallback: () => 1,
  addEventListener: () => {},
  removeEventListener: () => {},
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key)
  },
  sessionStorage: {
    getItem: (key: string) => session.get(key) ?? null,
    setItem: (key: string, value: string) => session.set(key, value),
    removeItem: (key: string) => session.delete(key)
  },
  window: { pengy: bridge }
});

const { currentPlace } = await import('@mempengy/ui/api');
const { activeId, activeWorkspaceId, allThreads, cloudCondition, placeFilter, placeStatus, places, setActivePlace, showTree } =
  await import('@mempengy/ui/state/library');
const { settings } = await import('@mempengy/ui/state/settings');
const { initState } = await import('@mempengy/ui/state/start');

beforeEach(() => {
  storage.clear();
  session.clear();
  setActivePlace('cloud');
  currentPlace.value = null;
  settings.value = null;
  places.value = [];
  placeStatus.value = {};
  activeId.value = null;
  activeWorkspaceId.value = null;
  allThreads.value = [];
  showTree({ workspaces: [], projects: [] });
});

function mockOfflineCloud(context: test.TestContext) {
  context.mock.method(bridge, 'invoke', async (channel: string) => {
    if (channel === 'places:list') {
      return [{ id: 'cloud', name: 'My Cloud', url: 'https://cloud.example.com', capabilities: [] }];
    }

    if (channel === 'places:libraries') {
      return [{ placeId: 'cloud', error: 'Cloud is unavailable' }];
    }

    if (channel === 'places:invoke') {
      throw new Error('Cloud request failed (530)');
    }

    if (channel === 'settings:get' || channel === 'projects:activate') {
      return localSettings;
    }

    if (channel === 'workspaces:list') {
      return localTree;
    }

    if (channel === 'threads:list') {
      return localRows;
    }

    return undefined;
  });
}

test('fresh desktop boot falls back to this computer when the last active cloud is offline', async (context) => {
  mockOfflineCloud(context);

  let isDraftReady = false;
  await initState(() => {
    isDraftReady = true;
  });
  // Allow the background refreshPlaces() continuation and fallback moveTo() to settle.
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(isDraftReady, true);
  assert.equal(places.value.length, 1);
  assert.equal(cloudCondition('cloud'), 'offline');
  assert.equal(placeFilter.value, null);
  assert.equal(currentPlace.value, null);
  assert.equal(settings.value, localSettings);
  assert.equal(allThreads.value.length, 1);
  assert.equal(allThreads.value[0]?.id, 'local-chat');
});

test('reload desktop boot loads local library and settings even when the last active cloud is offline', async (context) => {
  session.set('pengy.booted', '1');
  currentPlace.value = 'cloud';
  mockOfflineCloud(context);

  await initState(() => {});

  assert.equal(places.value.length, 1);
  assert.equal(cloudCondition('cloud'), 'offline');
  assert.equal(placeFilter.value, null);
  assert.equal(currentPlace.value, null);
  assert.equal(settings.value, localSettings);
  assert.equal(allThreads.value.length, 1);
  assert.equal(allThreads.value[0]?.id, 'local-chat');
});
