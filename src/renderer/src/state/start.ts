/** What the window opens on. */
import { api } from '../api';
import { store } from '@/lib/store';
import { resetNav } from '../history';
import { draftFolderPath, draftProjectId, setDraftProject } from './drafts';
import { appMode, rawThreads, refreshThreads, setActiveThread, setAppModeSilently, setOpenProject, threads } from './library';
import { newThread, openCodeFolder, selectThread } from './navigation';
import { guarded } from './notice';
import { refreshWorkspaces } from './projects';
import { refreshProviderUsage } from './providers';
import { settings } from './settings';
import { getBootOptions } from './pane-workspace';

export async function initState() {
  settings.value = await api.settings.get();
  void refreshProviderUsage();
  await refreshWorkspaces();
  await refreshThreads();
  const bootOptions = getBootOptions();
  // Torn-out windows specify the exact thread they were opened with via URL query.
  if (bootOptions.hasInitialThread) {
    const bootThread = bootOptions.initialThreadId ? rawThreads.find((thread) => thread.id === bootOptions.initialThreadId) : undefined;
    if (bootThread && bootThread.mode !== appMode.value) {
      setAppModeSilently(bootThread.mode);
    }

    if (bootThread) {
      await selectThread(bootThread.id, false);
      resetNav({ kind: 'thread', threadId: bootThread.id, mode: bootThread.mode });
    } else {
      await newThread(null, false);
      resetNav({ kind: 'draft', mode: appMode.value, projectId: null });
    }

    return;
  }

  // sessionStorage survives a renderer reload but not an app launch: only a reload restores the open chat,
  // a fresh launch opens on the new-chat page.
  const isReload = globalThis.sessionStorage?.getItem('pengy.booted') === '1';
  globalThis.sessionStorage?.setItem('pengy.booted', '1');
  const saved = isReload ? store.get('pengy.activeThreadId') : '';
  // The app closed in a chat of the other mode: reopen in that mode.
  const savedRow = saved ? rawThreads.find((thread) => thread.id === saved) : undefined;
  if (savedRow && savedRow.mode !== appMode.value) {
    setAppModeSilently(savedRow.mode);
  }

  if (saved === '') {
    // The app closed on a new-chat draft: restore it, draft text and project already persisted.
    setActiveThread(null);
    if (draftFolderPath.value) {
      await setOpenProject(null);
    } else {
      await setDraftProject(draftProjectId.value);
    }

    resetNav({ kind: 'draft', mode: appMode.value, projectId: draftProjectId.value });

    return;
  }

  const remembered = saved ? threads.value.find((thread) => thread.id === saved) : null;
  if (remembered) {
    await selectThread(remembered.id, false);
    resetNav({ kind: 'thread', threadId: remembered.id, mode: remembered.mode });

    return;
  }

  if (!threads.value.length) {
    await newThread(null, false);
    resetNav({ kind: 'draft', mode: appMode.value, projectId: null });
  } else {
    const first = threads.value[0];
    await selectThread(first.id, false);
    resetNav({ kind: 'thread', threadId: first.id, mode: first.mode });
  }
}

/** Opens the folders asked for from outside the window, once `started` (the start-up state) is in place. Returns an unsubscribe function. */
export function connectOpenRequests(started: Promise<unknown>) {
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
