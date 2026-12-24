// A folder opened from outside the window lands on a new code chat.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { WorkspaceTree } from '../../src/shared/ipc';

(globalThis as { window?: unknown }).window = {
  pengy: { invoke: async () => undefined }
};

const { openCodeFolder } = await import('../../src/renderer/src/state/navigation');
const { activeId, activeWorkspaceId, appMode, setActiveWorkspace, showTree } = await import('../../src/renderer/src/state/library');
const { focusedNewChat } = await import('../../src/renderer/src/state/drafts');

const project = (id: string, workspaceId: string) => ({ id, workspaceId, mode: 'code', folderPath: '/code/app', extraFolders: [] });
const tree = {
  workspaces: [{ id: 'first' }, { id: 'second' }],
  projects: [project('in-first', 'first'), project('in-second', 'second')]
} as unknown as WorkspaceTree;

beforeEach(() => {
  showTree(tree);
  setActiveWorkspace('second');
  appMode.value = 'work';
});

test('a folder with a project opens a new chat in it, preferring the current workspace', async () => {
  await openCodeFolder({ folder: '/code/app', projectIds: ['in-first', 'in-second'] });
  assert.equal(appMode.value, 'code');
  assert.equal(activeId.value, null);
  assert.equal(focusedNewChat().projectId, 'in-second');
  assert.equal(focusedNewChat().folderPath, null);
});

test('a project in another workspace takes the window there', async () => {
  await openCodeFolder({ folder: '/code/app', projectIds: ['in-first'] });
  assert.equal(focusedNewChat().projectId, 'in-first');
  assert.equal(activeWorkspaceId.value, 'first');
});

test('a new folder is held by the new chat until its first message', async () => {
  await openCodeFolder({ folder: '/code/new', projectIds: [] });
  assert.equal(focusedNewChat().projectId, null);
  assert.equal(focusedNewChat().folderPath, '/code/new');
});
