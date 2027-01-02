/** What the window opens on. */
import { api, apiAtPlace, currentPlace } from '../api';
import { store } from '@/lib/store';
import { resetNav } from '../history';
import { changeNewChat, focusedNewChat, lastPicked, setDraftProject } from './drafts';
import {
  activeId,
  activeWorkspaceId,
  allThreads,
  appMode,
  beginPaging,
  cloudCondition,
  fullTree,
  projectById,
  placeFilter,
  placeOf,
  workspaceTarget,
  refreshPlaces,
  setActiveThread,
  setAppModeSilently,
  setOpenProject,
  threadById,
  threads
} from './library';
import { enterPane, newThread, openCodeFolder, selectThread } from './navigation';
import { isChatGone } from './chats';
import { guarded } from './notice';
import { syncWorkspaceSelection } from './projects';
import { batch } from '@preact/signals-react';
import { lastSettingsOf, settings, applySettings } from './settings';
import { arePanesRestored, closePanesOf, getBootOptions, openPanes } from './pane-workspace';
import { renderSurface } from '../surface';
import { listenWebUrl, parseWebPath } from '../transport/web-url';

/** After a reload the split panes are back where they were; a chat deleted meanwhile, in another window, is not. */
export async function resumePanes() {
  // A cloud that is slow or offline has not said which chats it has, so its panes stay until it does.
  for (const { threadId } of openPanes.value) {
    if (threadId && isChatGone(threadId)) {
      closePanesOf(threadId);
    }
  }

  const openId = activeId.value;
  await enterPane(openId && !isChatGone(openId) ? openId : null);
}

/** A cloud that is offline and has neither cached workspaces nor settings yet cannot host a new-chat draft on boot. */
function isUnusableOfflinePlace(placeId: string | null): boolean {
  if (!placeId || renderSurface() !== 'electron') {
    return false;
  }

  const condition = cloudCondition(placeId);
  if (condition !== 'offline' && condition !== 'sign-in-required') {
    return false;
  }

  const hasWorkspaces = fullTree.peek().workspaces.some((workspace) => placeOf(workspace.id) === placeId);

  return !hasWorkspaces && !lastSettingsOf(placeId);
}

function restoreDraft() {
  setActiveThread(null);
  const { projectId, folderPath, workspaceId, placeId: savedPlace } = lastPicked();
  const project = projectById(projectId);
  const selected = !folderPath && project?.mode === appMode.value ? project.id : null;
  const candidatePlace = selected || folderPath ? placeOf(selected) : (savedPlace ?? placeFilter.peek());
  const placeId = isUnusableOfflinePlace(candidatePlace) ? null : candidatePlace;
  const nextProject = placeId === candidatePlace ? selected : null;
  const target = workspaceTarget(placeId, project?.workspaceId ?? (workspaceId && placeOf(workspaceId) === placeId ? workspaceId : undefined));
  changeNewChat({ folderPath: placeId === candidatePlace ? folderPath : null, projectId: nextProject, ...target });
  resetNav({ kind: 'draft', mode: appMode.value, projectId: nextProject, ...target });

  return setOpenProject(focusedNewChat().projectId, target);
}

async function startDraft(onDraftReady: () => void) {
  const savedWorkspaceId = store.get('pengy.activeWorkspaceId');
  const initial = await window.pengy?.initialLibrary?.();
  if (!initial) {
    return false;
  }

  globalThis.sessionStorage?.setItem('pengy.booted', '1');
  batch(() => {
    allThreads.value = initial.page.rows;
    syncWorkspaceSelection(initial.tree);
  });
  if (initial.page.more) {
    beginPaging();
  }

  // Activation queues behind app:ready in preload, before any submission the user can make.
  const savedProject = lastPicked().projectId;
  const activated = restoreDraft();
  void guarded(refreshPlaces()).then(() => {
    // The user may have opened a chat meanwhile, which says where they are.
    if (activeId.peek()) {
      return;
    }

    // Booting into an unreachable cloud with no cached workspaces or settings falls back to this computer so local work is never blocked.
    if (isUnusableOfflinePlace(placeFilter.peek())) {
      const target = workspaceTarget(null);
      changeNewChat({ folderPath: null, projectId: null, ...target });
      resetNav({ kind: 'draft', mode: appMode.value, projectId: null, ...target });
      void setOpenProject(null, target);

      return;
    }

    if (savedProject && placeOf(savedProject) !== null && projectById(savedProject) && !focusedNewChat().projectId) {
      changeNewChat({ projectId: savedProject, placeId: placeOf(savedProject) });
      void setOpenProject(savedProject);

      return;
    }

    // The cloud's workspaces have loaded: the draft goes back to the one the window was on.
    if (
      savedWorkspaceId &&
      activeWorkspaceId.peek() !== savedWorkspaceId &&
      placeOf(savedWorkspaceId) === placeFilter.peek() &&
      fullTree.peek().workspaces.some((workspace) => workspace.id === savedWorkspaceId)
    ) {
      const draftProjectId = focusedNewChat().projectId;
      const projectId = projectById(draftProjectId)?.workspaceId === savedWorkspaceId ? draftProjectId : null;
      void setDraftProject(projectId, workspaceTarget(placeFilter.peek(), savedWorkspaceId));
    }
  });
  onDraftReady();
  await activated;
  if (!settings.peek() && !isUnusableOfflinePlace(currentPlace.peek())) {
    await guarded(applySettings(api.settings.get()));
  }

  return true;
}

const hasBooted = () => globalThis.sessionStorage?.getItem('pengy.booted') === '1';

export async function initState(onDraftReady: () => void) {
  // Reloads, deep-linked web URLs, and torn-out windows validate restored IDs against the complete library.
  const isReload = hasBooted();
  const bootOptions = getBootOptions();
  const webRoute = renderSurface() === 'web' && typeof window !== 'undefined' ? parseWebPath(window.location.pathname) : null;
  const hasWebDeepLink = Boolean(webRoute?.threadId);
  if (!isReload && !arePanesRestored && !bootOptions.hasInitialThread && !hasWebDeepLink && (await startDraft(onDraftReady))) {
    return;
  }

  // Always bootstrap Desktop's local library and settings from this machine so an offline cloud never blocks local use.
  const bootstrapApi = renderSurface() === 'electron' ? apiAtPlace(null) : api;
  const [initialSettings, tree, rows] = await Promise.all([bootstrapApi.settings.get(), bootstrapApi.workspaces.list(), bootstrapApi.threads.list()]);
  batch(() => {
    settings.value = initialSettings;
    // syncWorkspaceSelection applies the active mode to both the tree and the thread list.
    allThreads.value = rows;
    syncWorkspaceSelection(tree);
  });

  await guarded(refreshPlaces());
  if (renderSurface() === 'web') {
    listenWebUrl(async (route) => {
      if (route.threadId && threadById(route.threadId)) {
        await openInitialThread(route.threadId);
      } else if (!route.threadId) {
        await newThread(route.projectId, false);
      }
    });
  }

  // Honor an explicit web deep-link URL even when split panes were previously saved in localStorage.
  if (webRoute?.threadId && threadById(webRoute.threadId)) {
    return openInitialThread(webRoute.threadId);
  }

  if (arePanesRestored) {
    await resumePanes();

    return;
  }

  if (bootOptions.hasInitialThread) {
    return openInitialThread(bootOptions.initialThreadId);
  }

  // sessionStorage survives a renderer reload but not an app launch: only a reload restores the open chat,
  // a fresh launch opens on the new-chat page.
  globalThis.sessionStorage?.setItem('pengy.booted', '1');
  const saved = isReload ? store.get('pengy.activeThreadId') : '';
  // The app closed in a chat of the other mode: reopen in that mode.
  const savedRow = threadById(saved);
  if (savedRow && savedRow.mode !== appMode.value) {
    setAppModeSilently(savedRow.mode);
  }

  if (saved === '') {
    return restoreDraft();
  }

  const remembered = saved ? threads.value.find((thread) => thread.id === saved) : null;
  if (remembered) {
    await selectThread(remembered.id, false);
    resetNav({ kind: 'thread', threadId: remembered.id, mode: remembered.mode });

    return;
  }

  if (!threads.value.length) {
    await newThread(null, false);
    resetNav({ kind: 'draft', mode: appMode.value, projectId: null, ...workspaceTarget(placeFilter.peek()) });
  } else {
    const first = threads.value[0];
    await selectThread(first.id, false);
    resetNav({ kind: 'thread', threadId: first.id, mode: first.mode });
  }
}

async function openInitialThread(id: string | null) {
  const thread = threadById(id);
  if (!thread) {
    await newThread(null, false);
    resetNav({ kind: 'draft', mode: appMode.value, projectId: null, ...workspaceTarget(placeFilter.peek()) });

    return;
  }

  if (thread.mode !== appMode.value) {
    setAppModeSilently(thread.mode);
  }

  await selectThread(thread.id, false);
  resetNav({ kind: 'thread', threadId: thread.id, mode: thread.mode });
}

/** Opens the folders asked for from outside the window, once `started` (the start-up state) is in place. Returns an unsubscribe function. */
export function connectOpenRequests(started: Promise<unknown>) {
  // Only the desktop app is asked to open a folder; a server has no answer to this.
  if (renderSurface() !== 'electron') {
    return undefined;
  }

  let queue = started;
  // One at a time: a second request must not overtake the first.
  const take = () => {
    queue = queue.then(async () => {
      const request = await guarded(api.app.takeOpenRequest());
      if (request) {
        await openCodeFolder(request);
      }
    });
  };

  take();

  return window.pengy?.on('app:openRequested', take);
}
