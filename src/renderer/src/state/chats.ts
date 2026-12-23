/** Changing chats, and turning the draft into one. */
import type { PermissionMode } from '../../../shared/events';
import type { ThreadRow } from '../../../shared/ipc';
import { api } from '../api';
import { store } from '@/lib/store';
import { pruneNavThread, replaceNav } from '../history';
import { copy } from '../../../themes/active';
import { draftFolderPath, draftHuddle, draftPlan, draftProjectId, setDraftProject, setDraftText } from './drafts';
import {
  activeId,
  activeWorkspaceId,
  appMode,
  createdThreadId,
  projectById,
  refreshThreads,
  setActiveThread,
  setOpenProject,
  threads,
  workspaceTree
} from './library';
import { newThread, selectThread } from './navigation';
import { guarded, notice } from './notice';
import { createProject, pickProjectFolder } from './projects';

/** Turns plan mode on or off for a chat. The list refreshes so the toggle shows it. */
export async function setPlanMode(id: string, on: boolean) {
  await guarded(api.threads.setPlan(id, on));
  await refreshThreads();
}

/** Turns huddle mode on or off for a chat: the agent starts a huddle for the request. */
export async function setHuddleMode(id: string, on: boolean) {
  await guarded(api.threads.setHuddleMode(id, on));
  await refreshThreads();
}

/** Sets what the agent may do without asking in one chat. Applies from the next message. */
export async function setThreadPermission(id: string, permission: PermissionMode) {
  await guarded(api.threads.setPermission(id, permission));
  await refreshThreads();
}

/** Switches the command sandbox on or off for one chat. */
export async function setThreadSandbox(id: string, isEnabled: boolean) {
  await guarded(api.threads.setSandbox(id, isEnabled));
  await refreshThreads();
}

/** The code project for a newly picked folder: the one that has it, else a new one. */
async function projectForFolder(folder: string, wid: string | null | undefined) {
  const existing = workspaceTree.value.projects.find((project) => project.mode === 'code' && project.folderPath === folder && project.workspaceId === wid);
  if (existing || !wid) {
    return existing;
  }

  return createProject(wid, folder.split(/[\\/]/).filter(Boolean).pop() ?? copy.dialogs.search.project, '', folder, 'code');
}

/** Puts the new chat in the project of the picked folder. Deletes the chat and returns null when that cannot be done. */
async function attachToFolder(created: ThreadRow, folder: string, wid: string | null | undefined): Promise<string | null> {
  const discard = async () => {
    await guarded(api.threads.delete(created.id));
    await refreshThreads();

    return null;
  };

  const project = await projectForFolder(folder, wid);
  if (!project || project.mode !== 'code' || project.folderPath !== folder) {
    if (project) {
      notice.value = copy.dialogs.project.notCode;
    }

    return discard();
  }

  if (created.projectId !== project.id) {
    await moveThread(created.id, project.id);
    await refreshThreads();
    if (!threads.value.some((thread) => thread.id === created.id && thread.projectId === project.id)) {
      return discard();
    }
  }

  return project.id;
}

/** Turns on the modes picked before the chat existed. */
async function applyDraftModes(id: string) {
  if (draftPlan.value) {
    draftPlan.value = false;
    await guarded(api.threads.setPlan(id, true));
  }

  if (draftHuddle.value) {
    draftHuddle.value = false;
    await guarded(api.threads.setHuddleMode(id, true));
  }
}

export async function materializeDraftThread(): Promise<ThreadRow | null> {
  const pendingFolder = draftFolderPath.value;
  const pid = pendingFolder ? null : draftProjectId.value;
  const wid = pid ? (projectById(pid)?.workspaceId ?? activeWorkspaceId.value) : activeWorkspaceId.value;
  // Create the chat first. A newly selected folder becomes a project only after this succeeds.
  const created = await api.threads.create(undefined, pid, wid, appMode.value, !!pendingFolder);
  let projectId = pid;
  if (pendingFolder) {
    projectId = await attachToFolder(created, pendingFolder, wid);
    if (!projectId) {
      return null;
    }
  }

  await applyDraftModes(created.id);
  await refreshThreads();
  createdThreadId.value = created.id;
  setActiveThread(created.id);
  replaceNav({ kind: 'thread', threadId: created.id, mode: appMode.value });
  setDraftText('');
  // Not setDraftProject(null): that would re-activate a project, but the new chat already carries its own.
  draftProjectId.value = null;
  store.set('pengy.draftProjectId', null);
  draftFolderPath.value = null;
  store.set('pengy.draftFolderPath', null);
  await setOpenProject(projectId);

  return { ...created, projectId };
}

export async function moveThread(id: string, projectId: string | null) {
  await guarded(api.threads.move(id, projectId));
  await refreshThreads();
  if (activeId.value === id) {
    await setOpenProject(projectId);
  }
}

export async function renameThread(id: string, title: string) {
  const name = title.trim();
  if (!name) {
    return;
  }

  const cur = threads.value.find((thread) => thread.id === id);
  if (cur && cur.title === name) {
    return;
  }

  await guarded(api.threads.rename(id, name));
  await refreshThreads();
}

/** Moving a chat to another workspace takes it out of its project. */
export async function moveThreadWorkspace(id: string, workspaceId: string | null) {
  await guarded(api.threads.moveWorkspace(id, workspaceId));
  await refreshThreads();
  if (activeId.value === id) {
    await setOpenProject(null);
  }
}

/** Code needs a folder: pick one, make a project from it in the current workspace, and make it the project for the chat being drafted. */
export async function addCodeProjectFromFolder() {
  const folder = await pickProjectFolder();
  const wid = activeWorkspaceId.value ?? workspaceTree.value.workspaces[0]?.id;
  if (!folder || !wid) {
    return;
  }

  const existing = workspaceTree.value.projects.find((project) => project.mode === 'code' && project.folderPath === folder && project.workspaceId === wid);
  if (existing) {
    if (activeId.value === null) {
      await setDraftProject(existing.id);
    } else {
      await moveThread(activeId.value, existing.id);
    }

    return;
  }

  if (activeId.value !== null) {
    const project = await createProject(wid, folder.split(/[\\/]/).filter(Boolean).pop() ?? copy.dialogs.search.project, '', folder, 'code');
    if (project) {
      await moveThread(activeId.value, project.id);
    }

    return;
  }

  await setDraftProject(null);
  draftFolderPath.value = folder;
  store.set('pengy.draftFolderPath', folder);
}

export async function removeThread(id: string) {
  await api.threads.delete(id);
  await refreshThreads();
  pruneNavThread(id);
  if (activeId.value === id) {
    if (!threads.value.length) {
      await newThread(null);
    } else {
      await selectThread(threads.value[0].id);
    }
  }
}
