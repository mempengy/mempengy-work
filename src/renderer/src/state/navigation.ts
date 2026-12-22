/** Moving between chats, new-chat drafts, modes and pages, with back and forward. */
import { signal } from '@preact/signals';
import type { ThreadMode } from '../../../shared/events';
import { store } from '@/lib/store';
import { recordNav, stepNav, type NavEntry } from '../history';
import { composerFocusTick, draftFolderPath, draftProjectId, setDraftProject } from './drafts';
import {
  activeId,
  activeThread,
  activeWorkspaceId,
  appMode,
  projectById,
  rawThreads,
  setActiveThread,
  setActiveWorkspace,
  setAppModeSilently,
  setOpenProject,
  threads
} from './library';

export const appPage = signal<'chat' | 'plugins'>('chat');
export const pluginSection = signal<'discover' | 'installed' | 'connectors' | 'skills'>('discover');
export const searchOpen = signal(false);

export async function selectThread(id: string, record = true) {
  appPage.value = 'chat';
  setActiveThread(id);
  const t = threads.value.find((x) => x.id === id);
  if (record) {
    recordNav({ kind: 'thread', threadId: id, mode: t?.mode ?? appMode.value });
  }

  const pid = t?.projectId ?? null;
  const wid = pid ? (projectById(pid)?.workspaceId ?? t?.workspaceId ?? null) : (t?.workspaceId ?? null);
  if (wid && wid !== activeWorkspaceId.value) {
    setActiveWorkspace(wid);
  }

  await setOpenProject(pid);
}

export function openPlugins(record = true) {
  appPage.value = 'plugins';
  if (record) {
    recordNav({ kind: 'plugins' });
  }
}

const isNavValid = (entry: NavEntry) => entry.kind !== 'thread' || rawThreads.some((t) => t.id === entry.threadId);

async function applyNavEntry(entry: NavEntry) {
  if (entry.kind === 'plugins') {
    openPlugins(false);

    return;
  }

  if (entry.mode !== appMode.value) {
    setAppModeSilently(entry.mode);
  }

  if (entry.kind === 'thread') {
    await selectThread(entry.threadId, false);

    return;
  }

  await newThread(entry.projectId, false);
}

export async function goBack() {
  const entry = stepNav(-1, isNavValid);
  if (entry) {
    await applyNavEntry(entry);
  }
}

export async function goForward() {
  const entry = stepNav(1, isNavValid);
  if (entry) {
    await applyNavEntry(entry);
  }
}

/** Switch between work and code: the sidebar shows that mode's chats and projects, and the app opens its latest chat (or a new one). */
export async function setAppMode(mode: ThreadMode) {
  if (mode === appMode.value) {
    return;
  }

  setAppModeSilently(mode);
  appPage.value = 'chat';
  draftProjectId.value = null;
  store.set('pengy.draftProjectId', null);
  draftFolderPath.value = null;
  store.set('pengy.draftFolderPath', null);
  if (!threads.value.length) {
    await newThread(null);
  } else {
    await selectThread(threads.value[0].id);
  }
}

export async function newThread(projectId?: string | null, record = true) {
  const openThread = activeId.value ? activeThread() : undefined;
  appPage.value = 'chat';
  setActiveThread(null);
  const openPid = openThread?.projectId && projectById(openThread.projectId) ? openThread.projectId : null;
  const pid = projectId !== undefined ? projectId : openThread ? openPid : draftProjectId.value;
  if (record) {
    recordNav({ kind: 'draft', mode: appMode.value, projectId: pid });
  }

  // Focus immediately rather than waiting on the projects:activate IPC round-trip.
  composerFocusTick.value++;
  // Keep a newly chosen folder on the draft when already drafting a new chat.
  if (projectId !== undefined || openThread || !draftFolderPath.value) {
    await setDraftProject(pid);
  }

  const p = projectById(pid);
  if (p && p.workspaceId !== activeWorkspaceId.value) {
    setActiveWorkspace(p.workspaceId);
  }
}
