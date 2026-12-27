/** Changing workspaces and projects. */
import type { ThreadMode } from '../../../shared/events';
import type { ProjectPatch, WorkspaceTree } from '../../../shared/ipc';
import { api, invokeAtPlace } from '../api';
import { activeProject, dropMissingProjects } from './drafts';
import {
  activeId,
  activeProjectId,
  activeWorkspaceId,
  appMode,
  fullTree,
  mergeTree,
  placeFilter,
  placeOf,
  workspaceForPlace,
  refreshThreads,
  setActivePlace,
  setActiveWorkspace,
  setOpenProject,
  showTree,
  workspaceTree
} from './library';
import { newThread, selectThread } from './navigation';
import { guarded } from './notice';

export function syncWorkspaceSelection(full: WorkspaceTree) {
  showTree(full);
  const selected = workspaceForPlace(placeFilter.peek() || null);
  if (selected !== activeWorkspaceId.peek()) {
    setActiveWorkspace(selected);
  }

  dropMissingProjects();
}

export async function refreshWorkspaces() {
  syncWorkspaceSelection(mergeTree(await api.workspaces.list()));
}

export async function createWorkspace(name: string, placeId?: string | null) {
  const prev = new Set(workspaceTree.value.workspaces.map((workspace) => workspace.id));
  const targetPlace = placeId !== undefined ? placeId || null : placeFilter.peek() || null;
  const tree = await guarded(invokeAtPlace(targetPlace, 'workspaces:create', name));
  if (!tree) {
    return;
  }

  const nextPlaceFilter = targetPlace ?? '';
  if (nextPlaceFilter !== placeFilter.peek()) {
    setActivePlace(nextPlaceFilter);
  }

  syncWorkspaceSelection(mergeTree(tree));
  const created = tree.workspaces.find((workspace) => !prev.has(workspace.id)) ?? tree.workspaces[tree.workspaces.length - 1];
  if (created && placeOf(created.id) === targetPlace) {
    setActiveWorkspace(created.id);
    await newThread(null);
  }
}

export async function renameWorkspace(id: string, name: string) {
  const tree = await guarded(api.workspaces.rename(id, name));
  if (tree) {
    syncWorkspaceSelection(mergeTree(tree));
  }
}

export async function deleteWorkspace(id: string) {
  const tree = await guarded(api.workspaces.delete(id));
  if (!tree) {
    return;
  }

  syncWorkspaceSelection(mergeTree(tree));
  await refreshThreads();
  if (activeId.value) {
    await selectThread(activeId.value, false);
  }
}

// oxlint-disable-next-line max-params -- exported signature used by the components
export async function createProject(
  workspaceId: string,
  name: string,
  instructions = '',
  folderPath: string | null = null,
  mode: ThreadMode = appMode.value,
  extraFolders: string[] = []
) {
  const prev = new Set(fullTree.value.projects.map((project) => project.id));
  const tree = await guarded(api.projects.create(workspaceId, name, instructions, folderPath, mode, extraFolders));
  if (!tree) {
    return undefined;
  }

  syncWorkspaceSelection(mergeTree(tree));

  const created = tree.projects.filter((project) => !prev.has(project.id) && project.workspaceId === workspaceId && project.mode === mode);

  return created.find((project) => project.folderPath === folderPath) ?? created[0];
}

export async function updateProject(id: string, patch: ProjectPatch) {
  const tree = await guarded(api.projects.update(id, patch));
  if (!tree) {
    return false;
  }

  syncWorkspaceSelection(mergeTree(tree));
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

  syncWorkspaceSelection(mergeTree(tree));
  await refreshThreads();
  if (activeProjectId.value === id) {
    await setOpenProject(null);
  }
}

export const pickProjectFolder = () => guarded(api.projects.pickFolder());
