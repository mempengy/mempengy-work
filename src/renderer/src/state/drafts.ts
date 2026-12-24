/** The new chats being written: their text, project and modes, before they exist. */
import { signal } from '@preact/signals';
import type { ThreadMode } from '../../../shared/events';
import { store, windowStore } from '@/lib/store';
import { activeId, activeThread, appMode, projectById, setOpenProject } from './library';
import { focusedPaneId } from './pane-workspace';

export const draftText = signal<string>(store.get('pengy.draftText') ?? '');
/** What has been picked for a chat that does not exist yet. */
export interface NewChat {
  mode: ThreadMode;
  projectId: string | null;
  /** A folder chosen for a code chat that does not have a project yet. */
  folderPath: string | null;
  /** Plan and huddle mode are applied when the first message creates the chat. */
  isPlanned: boolean;
  isHuddled: boolean;
}

const NEW_CHATS_KEY = 'pengy.newChats';

/** The new chat of each split pane, so that two side by side stay apart. */
const newChats = signal<Record<string, NewChat>>(windowStore.json(NEW_CHATS_KEY, {}));

const createNewChat = (): NewChat => ({ mode: appMode.value, projectId: null, folderPath: null, isPlanned: false, isHuddled: false });

export const newChatIn = (paneId: string | null): NewChat => newChats.value[paneId ?? ''] ?? createNewChat();

/** The new chat of the focused split pane. */
export const focusedNewChat = () => newChatIn(focusedPaneId.value);

export function changeNewChat(changes: Partial<NewChat>, paneId = focusedPaneId.value) {
  const next = { ...newChatIn(paneId), ...changes };
  newChats.value = { ...newChats.value, [paneId ?? '']: next };
  windowStore.set(NEW_CHATS_KEY, JSON.stringify(newChats.value));
  // The next window to open starts from the last pick.
  store.set('pengy.draftProjectId', next.projectId);
  store.set('pengy.draftFolderPath', next.folderPath);
}

/** Forgets what was picked in a pane. */
export const resetNewChat = (paneId = focusedPaneId.value) => changeNewChat(createNewChat(), paneId);

/** Fixes the mode of a pane's new chat, so that it stays when the window goes to a chat of the other mode. */
export function startNewChat(paneId: string) {
  if (!newChats.peek()[paneId]) {
    newChats.value = { ...newChats.peek(), [paneId]: createNewChat() };
  }
}

/** What was picked when the app last closed. */
export const lastPicked = () => ({ projectId: store.get('pengy.draftProjectId'), folderPath: store.get('pengy.draftFolderPath') });

/** Takes a deleted project out of the new chats that were to start in it. */
export function dropMissingProjects() {
  for (const [paneId, { projectId, mode }] of Object.entries(newChats.peek())) {
    if (projectId && projectById(projectId)?.mode !== mode) {
      changeNewChat({ projectId: null, folderPath: null }, paneId);
    }
  }
}

export const activeProject = () => projectById(activeId.value ? activeThread()?.projectId : focusedNewChat().projectId);

export function setDraftText(text: string) {
  draftText.value = text;
  store.set('pengy.draftText', text || null);
}

export async function setDraftProject(projectId: string | null) {
  changeNewChat({ projectId, folderPath: null });
  if (activeId.value === null) {
    await setOpenProject(projectId);
  }
}

/** Incremented whenever the UI wants the chat composer focused (e.g. clicking New chat even when already on a draft). */
export const composerFocusTick = signal(0);
