/** Changing workspaces and projects. */
import type { ThreadMode } from '../../../shared/events';
import type { ProjectPatch, WorkspaceTree } from '../../../shared/ipc';
import { api } from '../api';
import { activeProject, draftProjectId, setDraftProject } from './drafts';
import {
  activeId,
  activeProjectId,
  activeWorkspaceId,
  appMode,
  rawTree,
  refreshThreads,
  setActiveWorkspace,
  setOpenProject,
  showTree,
  workspaceTree
} from './library';
import { selectThread } from './navigation';
import { guarded } from './notice';

function syncWorkspaceSelection(full: WorkspaceTree) {
  showTree(full);
  const tree = workspaceTree.value;
  const valid = tree.workspaces.some((w) => w.id === activeWorkspaceId.value);
  if (!valid) {
    setActiveWorkspace(tree.workspaces[0]?.id ?? null);
  }

  if (draftProjectId.value && !tree.projects.some((p) => p.id === draftProjectId.value)) {
    void setDraftProject(null);
  }
}

export async function refreshWorkspaces() {
  syncWorkspaceSelection(await api.workspaces.list());
}

export async function createWorkspace(name: string) {
  const prev = new Set(workspaceTree.value.workspaces.map((w) => w.id));
  const tree = await guarded(api.workspaces.create(name));
  if (!tree) {
    return;
  }

  syncWorkspaceSelection(tree);
  const created = tree.workspaces.find((w) => !prev.has(w.id)) ?? tree.workspaces[tree.workspaces.length - 1];
  if (created) {
    setActiveWorkspace(created.id);
  }
}

export async function renameWorkspace(id: string, name: string) {
  const tree = await guarded(api.workspaces.rename(id, name));
  if (tree) {
    syncWorkspaceSelection(tree);
  }
}

export async function deleteWorkspace(id: string) {
  const tree = await guarded(api.workspaces.delete(id));
  if (!tree) {
    return;
  }

  syncWorkspaceSelection(tree);
  await refreshThreads();
  if (activeId.value) {
    await selectThread(activeId.value, false);
  }
}

export async function createProject(
  workspaceId: string,
  name: string,
  instructions = '',
  folderPath: string | null = null,
  mode: ThreadMode = appMode.value,
  extraFolders: string[] = []
) {
  const prev = new Set(rawTree.projects.map((p) => p.id));
  const tree = await guarded(api.projects.create(workspaceId, name, instructions, folderPath, mode, extraFolders));
  if (!tree) {
    return undefined;
  }

  syncWorkspaceSelection(tree);

  return tree.projects.find((p) => !prev.has(p.id) && p.workspaceId === workspaceId && p.mode === mode && p.folderPath === folderPath);
}

export async function updateProject(id: string, patch: ProjectPatch) {
  const tree = await guarded(api.projects.update(id, patch));
  if (!tree) {
    return false;
  }

  syncWorkspaceSelection(tree);
  if (activeProject()?.id === id) {
    await setOpenProject(id);
  }

  return true;
}

export async function deleteProject(id: string) {
  const tree = await guarded(api.projects.delete(id));
  if (!tree) {
    return;
  }

  syncWorkspaceSelection(tree);
  await refreshThreads();
  if (activeProjectId.value === id) {
    await setOpenProject(null);
  }
}

export const pickProjectFolder = () => guarded(api.projects.pickFolder());
