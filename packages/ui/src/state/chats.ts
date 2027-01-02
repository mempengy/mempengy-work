/** Changing chats, and turning the draft into one. */
import { batch } from '@preact/signals-react';
import type { PermissionMode } from '@mempengy/shared/events';
import type { ThreadRow } from '@mempengy/shared/ipc';
import { api, currentPlace, invokeAtPlace } from '../api';
import { pruneNavThread, replaceNav } from '../history';
import { copy } from '@mempengy/themes/active';
import {
  changeNewChat,
  composerDraftOf,
  draftTarget,
  focusedNewChat,
  pruneComposerDrafts,
  resetNewChat,
  setComposerDraft,
  setDraftProject,
  setDraftText,
  type NewChat
} from './drafts';
import {
  activeId,
  activeProjectId,
  activeWorkspaceId,
  createdThreadIds,
  fullTree,
  projectById,
  workspaceTarget,
  threadWorkspace,
  places,
  placeOf,
  placeStatus,
  refreshPlaces,
  refreshPlace,
  refreshThreads,
  setActiveThread,
  setOpenProject,
  nextChatAfter,
  isPlaceLoading,
  onPlaceLoaded,
  threadById,
  workspaceTree,
  type WorkspaceTarget
} from './library';
import { newThread, selectThread } from './navigation';
import { closePanesOf, focusedPaneId, openPanes, setPaneThread, topLeftPaneId } from './pane-workspace';
import { guarded, notice } from './notice';
import { settings, settingsOpen } from './settings';
import { createProject, pickProjectFolder, refreshWorkspaces } from './projects';

/** Turns plan mode on or off for a chat. The list refreshes so the toggle shows it. */
export async function setPlanMode(id: string, on: boolean) {
  await guarded(api.threads.setPlan(id, on));
  await refreshThreads(placeOf(id));
}

/** Turns one of a feature's modes on or off for a chat (the huddle's has the agent start a huddle for the request). */
export async function setChatMode(id: string, feature: string, isOn: boolean) {
  await guarded(api.threads.setMode(id, feature, isOn));
  await refreshThreads(placeOf(id));
}

/** Sets what the agent may do without asking in one chat. Applies from the next message. */
export async function setThreadPermission(id: string, permission: PermissionMode) {
  await guarded(api.threads.setPermission(id, permission));
  await refreshThreads(placeOf(id));
}

/** Switches the command sandbox on or off for one chat. */
export async function setThreadSandbox(id: string, isEnabled: boolean) {
  await guarded(api.threads.setSandbox(id, isEnabled));
  await refreshThreads(placeOf(id));
}

/** The code project for a newly picked folder: the one that has it, else a new one. */
async function projectForFolder(folder: string, wid: string | null | undefined) {
  const existing = fullTree.value.projects.find((project) => project.mode === 'code' && project.folderPath === folder && project.workspaceId === wid);
  if (existing || !wid) {
    return existing;
  }

  return createProject(wid, folder.split(/[\\/]/).filter(Boolean).pop() ?? copy.dialogs.search.project, '', folder, 'code');
}

/** Puts the new chat in the project of the picked folder. Deletes the chat and returns null when that cannot be done. */
async function attachToFolder(created: ThreadRow, folder: string, wid: string | null | undefined): Promise<string | null> {
  const discard = async () => {
    await guarded(api.threads.delete(created.id));
    await refreshThreads(placeOf(created.id));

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
    await refreshThreads(placeOf(created.id));
    if (threadById(created.id)?.projectId !== project.id) {
      return discard();
    }
  }

  return project.id;
}

/** Turns on the modes picked before the chat existed. */
async function applyDraftModes(id: string, { isPlanned, modes }: NewChat) {
  if (isPlanned) {
    await guarded(api.threads.setPlan(id, true));
  }

  for (const feature of modes) {
    await guarded(api.threads.setMode(id, feature, true));
  }
}

/** Makes the chat of the focused pane's new-chat page and opens it. `draft` stays in its box, for a message that is still to be taken. */
export async function materializeDraftThread(draft = '', onBeforeActivate?: (threadId: string) => void): Promise<ThreadRow | null> {
  const paneId = focusedPaneId.value;
  const newChat = focusedNewChat();
  const { mode, folderPath: pendingFolder } = newChat;
  const pid = pendingFolder ? null : newChat.projectId;
  const { placeId: place, workspaceId: wid } = draftTarget(newChat);
  // Create the chat first. A newly selected folder becomes a project only after this succeeds.
  const created = await invokeAtPlace(place, 'threads:create', undefined, pid, wid, mode, !!pendingFolder);
  let projectId = pid;
  if (pendingFolder) {
    projectId = await attachToFolder(created, pendingFolder, wid);
    if (!projectId) {
      return null;
    }
  }

  await applyDraftModes(created.id, newChat);
  await refreshThreads(place);
  const isStillFocused = focusedPaneId.value === paneId;
  batch(() => {
    createdThreadIds.value = new Set([...createdThreadIds.peek(), created.id]);
    replaceNav({ kind: 'thread', threadId: created.id, mode }, paneId);
    // What was typed (including anything typed while the chat was being created) goes with the chat.
    const carriedDraft = draft || composerDraftOf(paneId ?? '', null) || '';
    setComposerDraft(paneId ?? '', created.id, carriedDraft);
    if (paneId === topLeftPaneId.peek()) {
      setDraftText('', paneId ?? '');
    } else {
      setComposerDraft(paneId ?? '', null, '');
    }

    onBeforeActivate?.(created.id);

    if (isStillFocused) {
      setActiveThread(created.id);
    } else {
      setPaneThread(paneId, created.id);
    }

    resetNewChat(paneId);
  });

  if (isStillFocused) {
    await setOpenProject(projectId, workspaceTarget(place, created.workspaceId ?? wid));
  }

  return { ...created, projectId };
}

export async function moveThread(id: string, projectId: string | null) {
  await guarded(api.threads.move(id, projectId));
  await refreshThreads(placeOf(id));
  if (activeId.value === id) {
    await setOpenProject(projectId);
  }
}

export async function renameThread(id: string, title: string) {
  const name = title.trim();
  if (!name) {
    return;
  }

  const cur = threadById(id);
  if (cur && cur.title === name) {
    return;
  }

  await guarded(api.threads.rename(id, name));
  await refreshThreads(placeOf(id));
}

/** Moving a chat to another workspace takes it out of its project. */
export async function moveThreadWorkspace(id: string, workspaceId: string | null) {
  await guarded(api.threads.moveWorkspace(id, workspaceId));
  await refreshThreads(placeOf(id));
  const thread = threadById(id);
  if (thread && activeId.value === id) {
    await setOpenProject(null, workspaceTarget(placeOf(id), threadWorkspace(thread)));
  }
}

/** Code needs a folder: pick one, make a project from it in the current workspace, and make it the project for the chat being drafted. */
export async function addCodeProjectFromFolder() {
  const folder = await pickProjectFolder();
  const wid = activeId.value ? activeWorkspaceId.value : draftTarget(focusedNewChat()).workspaceId;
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
  changeNewChat({ folderPath: folder });
}

/** Where to go when a chat goes away: a sibling in its host and workspace, else a new chat there; if its cloud was removed, fall back to this computer. */
async function leaveRemovedChat(removed: WorkspaceTarget) {
  const isGoneCloud = !!removed.placeId && !places.peek().some((host) => host.id === removed.placeId);
  const target = isGoneCloud ? workspaceTarget(null) : removed;
  const nextChat = nextChatAfter(target);
  if (nextChat) {
    await selectThread(nextChat.id);
  } else {
    await newThread(null, true, target);
  }
}

function locationOf(id: string): WorkspaceTarget {
  const thread = threadById(id);

  return thread ? workspaceTarget(placeOf(id), threadWorkspace(thread)) : workspaceTarget(placeOf(id));
}

export async function removeThread(id: string) {
  const removedLocation = locationOf(id);
  await api.threads.delete(id);
  await refreshThreads(placeOf(id));
  pruneNavThread(id);
  pruneComposerDrafts((_, threadId) => threadId !== id);
  closePanesOf(id);
  if (activeId.value === id) {
    await leaveRemovedChat(removedLocation);
  }
}

/** Lists the chats and projects again after another window changed them, and lets go of the chats it deleted. */
async function followOtherWindow(placeId: string | null = null) {
  const focusedBefore = activeId.peek();
  const focusedLocation = focusedBefore ? locationOf(focusedBefore) : undefined;
  // A cloud's reply carries its workspaces too, so only this computer's are read apart from its chats.
  if (placeId) {
    await refreshPlace(placeId);
  } else {
    await refreshWorkspaces();
    await refreshThreads();
  }

  await letGoOfGoneChats(focusedLocation);
}

/** An open chat its host no longer lists. A cloud still loading, or not answering, has not said, so its chats are not gone yet. */
export function isChatGone(threadId: string) {
  return !threadById(threadId) && !isPlaceLoading(placeOf(threadId));
}

/** Closes the panes of chats their host no longer lists, and leaves the focused one if it went too. A cloud still loading keeps its chats. */
async function letGoOfGoneChats(focusedLocation?: WorkspaceTarget) {
  for (const { threadId } of openPanes.value) {
    if (threadId && isChatGone(threadId)) {
      pruneNavThread(threadId);
      closePanesOf(threadId);
    }
  }

  const focused = activeId.value;
  if (focused && isChatGone(focused)) {
    await leaveRemovedChat(focusedLocation ?? workspaceTarget(placeOf(focused)));
  }
}

/** Keeps this window's lists in step with the other windows. Returns how to stop. */
/**
 * Reads the settings again after another window changed them. The open project is the main process's one for every window, so
 * this window keeps showing its own until it is focused.
 */
async function followOtherWindowSettings() {
  const place = currentPlace.peek();
  const latest = await api.settings.get().catch(() => null);
  if (latest && currentPlace.peek() === place) {
    settings.value = {
      ...latest,
      onboarded: settings.peek()?.onboarded ?? latest.onboarded,
      workspace: settings.peek()?.workspace ?? latest.workspace,
      recents: settings.peek()?.recents ?? latest.recents
    };
  }
}

/** A focused window opens its own project again in the main process, which the last window focused may have changed. */
async function reopenOwnProject() {
  const place = currentPlace.peek();
  const latest = await api.settings.get().catch(() => null);
  if (currentPlace.peek() !== place) {
    return;
  }

  const ownProjectId = activeProjectId.peek();
  const ownFolder = projectById(ownProjectId)?.folderPath ?? null;
  if (latest && latest.workspace !== ownFolder) {
    await setOpenProject(ownProjectId);
  } else if (latest) {
    settings.value = { ...latest, onboarded: settings.peek()?.onboarded ?? latest.onboarded };
  }
}

export function connectOtherWindows() {
  const offPlaces = window.pengy?.on('places:changed', (payload) => {
    void guarded(
      refreshPlaces().then(async () => {
        const openPlaceId = payload?.openPlaceId;
        if (openPlaceId && places.peek().some((host) => host.id === openPlaceId)) {
          settingsOpen.value = false;
          const target = workspaceTarget(openPlaceId);
          const firstChat = nextChatAfter(target);
          if (firstChat) {
            await selectThread(firstChat.id);
          } else {
            await newThread(null, true, target);
          }

          return;
        }

        await followOtherWindow();
      })
    );
  });
  const offStatus = window.pengy?.on('places:status', ({ placeId, status }) => {
    placeStatus.value = { ...placeStatus.peek(), [placeId]: status };
    if (status === 'sign-in-required') {
      places.value = places.peek().map((place) => (place.id === placeId ? { ...place, displayName: undefined, account: undefined } : place));
    }

    if (status === 'connected') {
      if (currentPlace.peek() === placeId) {
        void setOpenProject(activeProjectId.peek());
      }

      void guarded(refreshPlaces());
    }
  });
  const offLibrary = window.pengy?.on('library:changed', (_, origin) => void followOtherWindow(origin.placeId));
  // Only the host this window is on has settings it shows.
  const offSettings = window.pengy?.on('settings:changed', (_, origin) => {
    if (origin.placeId === currentPlace.peek()) {
      void followOtherWindowSettings();
    }
  });
  // Panes kept open while their cloud was away close now if it no longer has their chat.
  const offLoaded = onPlaceLoaded((placeId) => {
    const focused = activeId.peek();
    const isShowingPlace = (focused && placeOf(focused) === placeId) || openPanes.peek().some(({ threadId }) => threadId && placeOf(threadId) === placeId);
    if (isShowingPlace) {
      void guarded(letGoOfGoneChats());
    }
  });
  const onFocus = () => void reopenOwnProject();
  addEventListener('focus', onFocus);

  return () => {
    offLoaded();
    offPlaces?.();
    offStatus?.();
    offLibrary?.();
    offSettings?.();
    removeEventListener('focus', onFocus);
  };
}
