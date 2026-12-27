/** Changing workspaces and projects. */
import type { ThreadMode } from '@mempengy/shared/events';
import type { ProjectPatch, WorkspaceTree } from '@mempengy/shared/ipc';
import { api, invokeAtPlace } from '../api';
import { activeProject, dropMissingProjects } from './drafts';
import {
  activeId,
  activeProjectId,
  activeWorkspaceId,
  appMode,
  mergeTree,
  placeFilter,
  isPlaceLoading,
  placeOf,
  workspaceForPlace,
  refreshThreads,
  moveTo,
  setActiveWorkspace,
  projectById,
  setOpenProject,
  showTree,
  places,
  workspaceTarget
} from './library';
import { newThread, selectThread } from './navigation';
import { copy } from '@mempengy/themes/active';
import { guarded, notice } from './notice';

export function syncWorkspaceSelection(full: WorkspaceTree) {
  showTree(full);
  const selected = workspaceForPlace(placeFilter.peek());
  const savedWorkspaceId = activeWorkspaceId.peek();
  // A cloud's workspaces arrive after the window opens, so its saved workspace is not forgotten while they are missing.
  const isSavedWorkspaceLoading =
    selected === null && !!savedWorkspaceId && isPlaceLoading(placeOf(savedWorkspaceId)) && placeOf(savedWorkspaceId) === placeFilter.peek();
  if (selected !== savedWorkspaceId && !isSavedWorkspaceLoading) {
    // The open workspace went away (or none was open). With no open project elsewhere, only the workspace differs; an open project in
    // another workspace has to close with it, which moves the whole location.
    const projectId = activeProjectId.peek();
    if (projectId && projectById(projectId)?.workspaceId !== selected) {
      void moveTo({ placeId: placeFilter.peek(), workspaceId: selected, projectId: null });
    } else {
      setActiveWorkspace(selected);
    }
  }

  dropMissingProjects();
}

export async function refreshWorkspaces() {
  syncWorkspaceSelection(mergeTree(null, await api.workspaces.list()));
}

export function isWorkspaceHostAvailable(placeId: string | null) {
  return placeId === null || places.value.some((host) => host.id === placeId);
}

export async function createWorkspace(name: string, placeId: string | null) {
  if (!isWorkspaceHostAvailable(placeId)) {
    notice.value = copy.dialogs.workspace.hostUnavailable;

    return false;
  }

  const tree = await guarded(invokeAtPlace(placeId, 'workspaces:create', name));
  if (!tree) {
    return false;
  }

  const created = tree.workspaces.find((workspace) => workspace.id === tree.createdId);
  if (!created || placeOf(created.id) !== placeId) {
    notice.value = copy.dialogs.workspace.creationFailed;

    return false;
  }

  syncWorkspaceSelection(mergeTree(placeId, tree));
  await newThread(null, true, workspaceTarget(placeId, created.id));

  return true;
}

export async function renameWorkspace(id: string, name: string) {
  const placeId = placeOf(id);
  if (!isWorkspaceHostAvailable(placeId)) {
    notice.value = copy.dialogs.workspace.hostUnavailable;

    return false;
  }

  const tree = await guarded(api.workspaces.rename(id, name));
  if (!tree) {
    return false;
  }

  syncWorkspaceSelection(mergeTree(placeId, tree));

  if (!tree.workspaces.some((workspace) => workspace.id === id)) {
    notice.value = copy.system.projects.noWorkspace;

    return false;
  }

  return true;
}

export async function deleteWorkspace(id: string) {
  const tree = await guarded(api.workspaces.delete(id));
  if (!tree) {
    return;
  }

  syncWorkspaceSelection(mergeTree(placeOf(id), tree));
  await refreshThreads(placeOf(id));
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
  const tree = await guarded(api.projects.create(workspaceId, name, instructions, folderPath, mode, extraFolders));
  if (!tree) {
    return undefined;
  }

  syncWorkspaceSelection(mergeTree(placeOf(workspaceId), tree));

  return tree.projects.find((project) => project.id === tree.createdId && project.workspaceId === workspaceId);
}

export async function updateProject(id: string, patch: ProjectPatch) {
  const tree = await guarded(api.projects.update(id, patch));
  if (!tree) {
    return false;
  }

  syncWorkspaceSelection(mergeTree(placeOf(id), tree));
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

  syncWorkspaceSelection(mergeTree(placeOf(id), tree));
  await refreshThreads(placeOf(id));
  if (activeProjectId.value === id) {
    await setOpenProject(null);
  }
}

export const pickProjectFolder = () => guarded(api.projects.pickFolder());
