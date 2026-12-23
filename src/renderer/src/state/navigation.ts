/** Moving between chats, new-chat drafts, modes and pages, with back and forward. */
import { signal } from '@preact/signals';
import type { ThreadMode } from '../../../shared/events';
import type { OpenRequest } from '../../../shared/ipc';
import { store } from '@/lib/store';
import { recordNav, stepNav, type NavEntry } from '../history';
import { composerFocusTick, draftFolderPath, draftProjectId, setDraftProject } from './drafts';
import { settingsOpen } from './settings';
import {
  activeId,
  activeThread,
  activeWorkspaceId,
  appMode,
  projectById,
  rawThreads,
  rawTree,
  setActiveThread,
  setActiveWorkspace,
  setAppModeSilently,
  setOpenProject,
  threads
} from './library';

export const appPage = signal<'chat' | 'plugins'>('chat');
export const pluginSection = signal<'discover' | 'installed' | 'connectors' | 'skills'>('discover');
export const searchOpen = signal(false);

/** The workspace a chat belongs to: its project's, else its own. */
const workspaceOf = (projectId: string | null, ownWorkspaceId: string | null) =>
  projectId ? (projectById(projectId)?.workspaceId ?? ownWorkspaceId) : ownWorkspaceId;

export async function selectThread(id: string, record = true) {
  appPage.value = 'chat';
  setActiveThread(id);
  const thread = threads.value.find((item) => item.id === id);
  if (record) {
    recordNav({ kind: 'thread', threadId: id, mode: thread?.mode ?? appMode.value });
  }

  const pid = thread?.projectId ?? null;
  const wid = workspaceOf(pid, thread?.workspaceId ?? null);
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

const isNavValid = (entry: NavEntry) => entry.kind !== 'thread' || rawThreads.some((thread) => thread.id === entry.threadId);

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
  const inheritedPid = openThread ? openPid : draftProjectId.value;
  const pid = projectId !== undefined ? projectId : inheritedPid;
  if (record) {
    recordNav({ kind: 'draft', mode: appMode.value, projectId: pid });
  }

  // Focus immediately rather than waiting on the projects:activate IPC round-trip.
  composerFocusTick.value++;
  // Keep a newly chosen folder on the draft when already drafting a new chat.
  if (projectId !== undefined || openThread || !draftFolderPath.value) {
    await setDraftProject(pid);
  }

  const project = projectById(pid);
  if (project && project.workspaceId !== activeWorkspaceId.value) {
    setActiveWorkspace(project.workspaceId);
  }
}

/** A folder opened from outside the window (the command line, the Dock, Finder): a new code chat on it. */
export async function openCodeFolder({ folder, projectIds }: OpenRequest) {
  setAppModeSilently('code');
  settingsOpen.value = false;
  searchOpen.value = false;
  const matches = rawTree.projects.filter((project) => projectIds.includes(project.id));
  const existing = matches.find((project) => project.workspaceId === activeWorkspaceId.value) ?? matches[0];
  await newThread(existing?.id ?? null);
  if (!existing) {
    // The project is made with the first message, as for a folder picked on the new-chat page.
    draftFolderPath.value = folder;
    store.set('pengy.draftFolderPath', folder);
  }
}
