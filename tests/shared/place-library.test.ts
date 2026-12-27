import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodePlaceId } from '@mempengy/shared/place-id';
import { scopeThread, scopeWorkspaceTree, unwrapPlaceIds } from '@mempengy/shared/place-library';
import type { ThreadRow, WorkspaceTree } from '@mempengy/shared/ipc';

test('scopes project and chat identities without changing user content', () => {
  const tree: WorkspaceTree = {
    workspaces: [{ id: 'w', name: 'Workspace', createdAt: 1 }],
    projects: [
      { id: 'p', workspaceId: 'w', name: 'Project', instructions: 'w', folderPath: null, extraFolders: [], mode: 'work', allowedCommands: [], createdAt: 1 }
    ]
  };
  const thread: ThreadRow = {
    id: 't',
    title: 'p',
    workspace: null,
    workspaceId: 'w',
    projectId: 'p',
    parentId: null,
    model: '',
    mode: 'work',
    plan: false,
    modes: [],
    permission: null,
    sandbox: null,
    updatedAt: 1
  };
  const remoteTree = scopeWorkspaceTree('cloud', tree);
  const remoteThread = scopeThread('cloud', thread);
  assert.equal(remoteTree.projects[0].workspaceId, remoteTree.workspaces[0].id);
  assert.equal(remoteThread.projectId, remoteTree.projects[0].id);
  assert.equal(remoteThread.title, 'p');
  assert.equal(remoteTree.projects[0].instructions, 'w');
  assert.deepEqual(decodePlaceId(remoteThread.id), { placeId: 'cloud', id: 't' });
  assert.deepEqual(unwrapPlaceIds([remoteThread.id, remoteThread.projectId, null]), { placeId: 'cloud', ids: ['t', 'p', null] });
  assert.throws(() => unwrapPlaceIds([remoteThread.id, 'local-id']));
  assert.throws(() => unwrapPlaceIds([remoteThread.id, scopeThread('other', thread).id]));
});
