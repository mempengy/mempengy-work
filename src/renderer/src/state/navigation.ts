/** Moving between chats, new-chat drafts, modes and pages, with back and forward. */
import { signal } from '@preact/signals';
import type { ThreadMode } from '../../../shared/events';
import type { OpenRequest } from '../../../shared/ipc';
import { featurePageById } from '../contrib-host/registry';
import { recordNav, startNav, stepNav, type NavEntry } from '../history';
import { changeNewChat, composerFocusTick, draftTarget, focusedNewChat, resetNewChat, setDraftProject } from './drafts';
import { currentPlace } from '../api';
import { copy } from '../../../themes/active';
import { notice } from './notice';
import { settingsOpen } from './settings';
import {
  activeId,
  activeProjectId,
  activeThread,
  activeWorkspaceId,
  allThreads,
  appMode,
  fullTree,
  projectById,
  completeLibrary,
  setActiveThread,
  moveTo,
  nextChatAfter,
  placeOf,
  placeFilter,
  placeStatus,
  workspaceTarget,
  type WorkspaceTarget,
  threadWorkspace,
  setAppModeSilently,
  threadById,
  threads
} from './library';
import { focusedPaneId, newChatStarted } from './pane-workspace';

export type AppPage = 'chat' | 'plugins' | `contrib:${string}`;

export const appPage = signal<AppPage>('chat');
export const pluginSection = signal<'discover' | 'installed' | 'connectors' | 'skills'>('discover');
export const searchOpen = signal(false);

/** The place the focused split pane is at. */
function currentEntry(): NavEntry {
  const threadId = activeId.value;
  if (threadId) {
    return { kind: 'thread', threadId, mode: activeThread()?.mode ?? appMode.value };
  }

  const draft = focusedNewChat();

  return { kind: 'draft', mode: draft.mode, projectId: draft.projectId, ...draftTarget(draft) };
}

/** Takes the sidebar, the workspace and the open project to where the focused split pane is. */
async function followFocusedPane() {
  const thread = activeThread();
  const draft = focusedNewChat();
  const mode = thread?.mode ?? draft.mode;
  if (mode !== appMode.value) {
    setAppModeSilently(mode);
  }

  const pid = thread ? thread.projectId : draft.projectId;
  const target = thread ? workspaceTarget(placeOf(thread.id), threadWorkspace(thread)) : draftTarget(draft);
  const { workspaceId, placeId } = target;
  const isUnchanged =
    pid === activeProjectId.value && workspaceId === activeWorkspaceId.value && placeId === placeFilter.peek() && placeId === currentPlace.peek();
  // Moving to where the user already is would only clear and reload the settings.
  if (!isUnchanged) {
    await moveTo({ placeId, workspaceId, projectId: pid });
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
  if (placeStatus.peek()[placeOf(id) ?? ''] === 'stale') {
    notice.value = copy.dialogs.workspace.hostUnavailable;
  }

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

  const placeId = entry.placeId === undefined ? placeFilter.peek() : entry.placeId;
  await newThread(entry.projectId, false, workspaceTarget(placeId, entry.workspaceId ?? undefined));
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
  const latest = threads.value.find((thread) => placeOf(thread.id) === placeFilter.peek());
  if (!latest) {
    await newThread(null);
  } else {
    await selectThread(latest.id);
  }
}

let workspaceRequest = 0;

export async function switchWorkspace(workspaceId: string) {
  const request = ++workspaceRequest;
  const placeId = placeOf(workspaceId);
  const paneId = focusedPaneId.peek();
  const mode = appMode.peek();
  const previous = activeWorkspaceId.peek();
  const threadId = activeId.peek();
  const pending = completeLibrary();
  if (pending) {
    await pending;
  }

  if (
    request !== workspaceRequest ||
    paneId !== focusedPaneId.peek() ||
    previous !== activeWorkspaceId.peek() ||
    mode !== appMode.peek() ||
    threadId !== activeId.peek()
  ) {
    return;
  }

  if (!fullTree.peek().workspaces.some((workspace) => workspace.id === workspaceId)) {
    return;
  }

  const target = workspaceTarget(placeId, workspaceId);
  const openThread = threadById(threadId);
  if (openThread) {
    // A chat open in another workspace would leave the composer and settings on the old host, so the view goes to this workspace's chat.
    if (threadWorkspace(openThread) === workspaceId) {
      await moveTo({ placeId, workspaceId, projectId: openThread.projectId ?? null });

      return;
    }

    const nextChat = nextChatAfter(target);
    if (nextChat) {
      await selectThread(nextChat.id);
    } else {
      await newThread(null, true, target);
    }

    return;
  }

  if (!allThreads.peek().some((thread) => threadWorkspace(thread) === workspaceId)) {
    await newThread(null, true, target);
  } else {
    const activation = setDraftProject(null, target);
    recordNav(currentEntry());
    await activation;
  }
}

export async function switchPlace(placeId: string | null) {
  if (placeId === placeFilter.peek()) {
    return;
  }

  await newThread(null, true, workspaceTarget(placeId));
}

export async function newThread(projectId?: string | null, record = true, target?: WorkspaceTarget) {
  const openThread = activeId.value ? activeThread() : undefined;
  appPage.value = 'chat';
  setActiveThread(null);
  // A new chat starts with the right pane closed. Focusing a pane that already has one is not starting it, and keeps it as it was.
  newChatStarted.value = { paneId: focusedPaneId.peek() };
  const activeWsId = activeWorkspaceId.peek();
  const inActiveWorkspace = (candidateId: string | null | undefined) => {
    const project = candidateId ? projectById(candidateId) : undefined;

    return project && (!activeWsId || project.workspaceId === activeWsId) ? project.id : null;
  };

  const openPid = inActiveWorkspace(openThread?.projectId);
  const inheritedPid = openThread ? openPid : inActiveWorkspace(focusedNewChat().projectId);
  const pid = projectId !== undefined ? projectId : inheritedPid;
  changeNewChat({ mode: appMode.value });
  // Focus immediately rather than waiting on the projects:activate IPC round-trip.
  composerFocusTick.value++;
  // Keep a newly chosen folder on the draft when already drafting a new chat.
  const activation = projectId !== undefined || openThread || !focusedNewChat().folderPath ? setDraftProject(pid, target) : undefined;
  if (record) {
    recordNav(currentEntry());
  }

  await activation;
}

/** A folder opened from outside the window (the command line, the Dock, Finder): a new code chat on it. */
export async function openCodeFolder({ folder, projectIds }: OpenRequest) {
  setAppModeSilently('code');
  settingsOpen.value = false;
  searchOpen.value = false;
  const matches = fullTree.value.projects.filter((project) => projectIds.includes(project.id));
  const existing = matches.find((project) => project.workspaceId === activeWorkspaceId.value) ?? matches[0];
  await newThread(existing?.id ?? null, true, existing ? undefined : workspaceTarget(null));
  if (!existing) {
    // The project is made with the first message, as for a folder picked on the new-chat page.
    changeNewChat({ folderPath: folder, placeId: null });
  }
}
