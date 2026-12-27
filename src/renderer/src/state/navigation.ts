/** Moving between chats, new-chat drafts, modes and pages, with back and forward. */
import { signal } from '@preact/signals';
import type { ThreadMode } from '../../../shared/events';
import type { OpenRequest } from '../../../shared/ipc';
import { featurePageById } from '../contrib-host/registry';
import { recordNav, startNav, stepNav, type NavEntry } from '../history';
import { changeNewChat, composerFocusTick, focusedNewChat, resetNewChat, setDraftProject } from './drafts';
import { settingsOpen } from './settings';
import {
  activeId,
  activeProjectId,
  activeThread,
  activeWorkspaceId,
  appMode,
  fullTree,
  projectById,
  completeLibrary,
  setActiveThread,
  setActivePlace,
  placeOf,
  setActiveWorkspace,
  setAppModeSilently,
  setOpenProject,
  threadById,
  threads
} from './library';
import { focusedPaneId, newChatStarted } from './pane-workspace';

export type AppPage = 'chat' | 'plugins' | `contrib:${string}`;

export const appPage = signal<AppPage>('chat');
export const pluginSection = signal<'discover' | 'installed' | 'connectors' | 'skills'>('discover');
export const searchOpen = signal(false);

/** The workspace a chat belongs to: its project's, else its own. */
const workspaceOf = (projectId: string | null, ownWorkspaceId: string | null) =>
  projectId ? (projectById(projectId)?.workspaceId ?? ownWorkspaceId) : ownWorkspaceId;

/** The place the focused split pane is at. */
function currentEntry(): NavEntry {
  const threadId = activeId.value;
  if (threadId) {
    return { kind: 'thread', threadId, mode: activeThread()?.mode ?? appMode.value };
  }

  const { mode, projectId } = focusedNewChat();

  return { kind: 'draft', mode, projectId };
}

/** Takes the sidebar, the workspace and the open project to where the focused split pane is. */
async function followFocusedPane() {
  const thread = activeThread();
  const newChat = activeId.value ? null : focusedNewChat();
  const mode = thread?.mode ?? newChat?.mode ?? appMode.value;
  if (mode !== appMode.value) {
    setAppModeSilently(mode);
  }

  const pid = (newChat ? newChat.projectId : thread?.projectId) ?? null;
  const wid = workspaceOf(pid, thread?.workspaceId ?? null);
  if (wid) {
    const targetPlace = placeOf(wid) ?? '';
    setActivePlace(targetPlace);
    if (wid !== activeWorkspaceId.value) {
      setActiveWorkspace(wid);
    }
  }

  if (pid !== activeProjectId.value || !pid) {
    await setOpenProject(pid);
  }
}

/** The user went to another split pane, which shows this chat (null: a new one). */
export async function enterPane(threadId: string | null) {
  if (activeId.value !== threadId) {
    setActiveThread(threadId);
  }

  startNav(currentEntry());
  await followFocusedPane();
}

export async function selectThread(id: string, record = true) {
  if (!threadById(id)) {
    // Search can find a chat whose sidebar page has not arrived yet.
    await completeLibrary();
    if (!threadById(id)) {
      return;
    }
  }

  appPage.value = 'chat';
  setActiveThread(id);
  if (record) {
    recordNav(currentEntry());
  }

  await followFocusedPane();
}

export function openPlugins(record = true) {
  appPage.value = 'plugins';
  if (record) {
    recordNav({ kind: 'plugins' });
  }
}

export function openFeaturePage(id: `contrib:${string}`, record = true) {
  const page = featurePageById(id);
  if (page?.modes?.length && !page.modes.includes(appMode.value)) {
    setAppModeSilently(page.modes[0]);
  }

  appPage.value = id;
  if (record) {
    recordNav({ kind: 'feature-page', id });
  }
}

const isNavValid = (entry: NavEntry) =>
  (entry.kind !== 'thread' || !!threadById(entry.threadId)) && (entry.kind !== 'feature-page' || !!featurePageById(entry.id));

async function applyNavEntry(entry: NavEntry) {
  if (entry.kind === 'plugins') {
    openPlugins(false);

    return;
  }

  if (entry.kind === 'feature-page') {
    openFeaturePage(entry.id, false);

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

  await completeLibrary();
  setAppModeSilently(mode);
  appPage.value = 'chat';
  resetNewChat();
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
  // A new chat starts with the right pane closed. Focusing a pane that already has one is not starting it, and keeps it as it was.
  newChatStarted.value = { paneId: focusedPaneId.peek() };
  const openPid = openThread?.projectId && projectById(openThread.projectId) ? openThread.projectId : null;
  const inheritedPid = openThread ? openPid : focusedNewChat().projectId;
  const pid = projectId !== undefined ? projectId : inheritedPid;
  changeNewChat({ mode: appMode.value });
  if (record) {
    recordNav({ kind: 'draft', mode: appMode.value, projectId: pid });
  }

  // Focus immediately rather than waiting on the projects:activate IPC round-trip.
  composerFocusTick.value++;
  // Keep a newly chosen folder on the draft when already drafting a new chat.
  if (projectId !== undefined || openThread || !focusedNewChat().folderPath) {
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
  const matches = fullTree.value.projects.filter((project) => projectIds.includes(project.id));
  const existing = matches.find((project) => project.workspaceId === activeWorkspaceId.value) ?? matches[0];
  await newThread(existing?.id ?? null);
  if (!existing) {
    // The project is made with the first message, as for a folder picked on the new-chat page.
    changeNewChat({ folderPath: folder });
  }
}
