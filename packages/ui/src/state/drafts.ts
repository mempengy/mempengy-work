/** The new chats being written: their text, project and modes, before they exist. */
import { effect, signal } from '@preact/signals-react';
import type { ThreadMode } from '@mempengy/shared/events';
import { store, windowStore } from '@/lib/store';
import {
  activeId,
  activeThread,
  appMode,
  onPlacesRemoved,
  placeFilter,
  placeOf,
  projectById,
  setOpenProject,
  workspaceForPlace,
  workspaceTarget,
  type WorkspaceTarget
} from './library';
import { readStoredPlace, writeStoredPlace } from './place-storage';
import { focusedPaneId, keepPerPane, openPanes } from './pane-workspace';

export const draftText = signal<string>(store.get('pengy.draftText') ?? '');
/** What has been picked for a chat that does not exist yet. */
export interface NewChat extends WorkspaceTarget {
  mode: ThreadMode;
  projectId: string | null;
  /** A folder chosen for a code chat that does not have a project yet. */
  folderPath: string | null;
  /** Plan mode and the modes of features (by feature id) are applied when the first message creates the chat. */
  isPlanned: boolean;
  modes: string[];
}

const NEW_CHATS_KEY = 'pengy.newChats';

/** The new chat of each split pane, so that two side by side stay apart. */
const newChats = signal<Record<string, NewChat>>(windowStore.json(NEW_CHATS_KEY, {}));

const createNewChat = (): NewChat => ({
  mode: appMode.value,
  ...workspaceTarget(placeFilter.peek()),
  projectId: null,
  folderPath: null,
  isPlanned: false,
  modes: []
});

export function draftTarget(draft: NewChat): WorkspaceTarget {
  const project = projectById(draft.projectId);
  if (project) {
    return workspaceTarget(placeOf(project.id), project.workspaceId);
  }

  // Older saved drafts have no workspace, and a host can still be loading its library.
  const savedPlace = draft.placeId === undefined ? placeFilter.peek() : draft.placeId;
  const placeId = draft.folderPath ? null : savedPlace;

  return workspaceTarget(placeId, draft.workspaceId ?? undefined);
}

export const draftPlace = (draft: NewChat) => draftTarget(draft).placeId;

export function newChatIn(paneId: string | null): NewChat {
  const saved = newChats.value[paneId ?? ''];

  return saved ? { ...saved, ...draftTarget(saved) } : createNewChat();
}

/** The new chat of the focused split pane. */
export const focusedNewChat = () => newChatIn(focusedPaneId.value);

export function changeNewChat(changes: Partial<NewChat>, paneId = focusedPaneId.value) {
  const next = { ...newChatIn(paneId), ...changes };
  if (changes.projectId || changes.folderPath) {
    Object.assign(next, draftTarget(next));
  }

  newChats.value = { ...newChats.value, [paneId ?? '']: next };
  windowStore.set(NEW_CHATS_KEY, JSON.stringify(newChats.value));
  // The next window to open starts from the last pick.
  store.set('pengy.draftProjectId', next.projectId);
  store.set('pengy.draftFolderPath', next.folderPath);
  store.set('pengy.draftWorkspaceId', next.workspaceId);
  writeStoredPlace('pengy.draftPlaceId', next.placeId ?? null);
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
export const lastPicked = () => ({
  projectId: store.get('pengy.draftProjectId'),
  folderPath: store.get('pengy.draftFolderPath'),
  workspaceId: store.get('pengy.draftWorkspaceId'),
  placeId: readStoredPlace('pengy.draftPlaceId')
});

/** Takes a deleted project out of the new chats that were to start in it. */
export function dropMissingProjects() {
  for (const [paneId, { projectId, mode }] of Object.entries(newChats.peek())) {
    if (projectId && projectById(projectId)?.mode !== mode) {
      changeNewChat({ projectId: null, folderPath: null }, paneId);
    }
  }
}

export const activeProject = () => projectById(activeId.value ? activeThread()?.projectId : focusedNewChat().projectId);

const COMPOSER_DRAFTS_KEY = 'pengy.composerDrafts';

/** What has been typed and not sent yet, per split pane and chat, so that it stays with the chat it was typed in. */
const composerDrafts = signal<Record<string, string>>(windowStore.json(COMPOSER_DRAFTS_KEY, {}));

const draftSlot = (paneId: string, threadId: string | null) => `${paneId} ${threadId ?? '__new__'}`;

function saveComposerDrafts(next: Record<string, string>) {
  composerDrafts.value = next;
  windowStore.set(COMPOSER_DRAFTS_KEY, JSON.stringify(next));
}

/** The text waiting in a pane's box for a chat; undefined when nothing was ever typed there. Else what a closed pane left for the chat. */
export const composerDraftOf = (paneId: string, threadId: string | null): string | undefined =>
  composerDrafts.value[draftSlot(paneId, threadId)] ?? (threadId && paneId ? composerDrafts.value[draftSlot('', threadId)] : undefined);

/** Keeps the text in a pane's box for a chat. A new chat keeps an emptied box, so that it does not fall back to the saved draft. */
export function setComposerDraft(paneId: string, threadId: string | null, text: string) {
  const slot = draftSlot(paneId, threadId);
  if (composerDrafts.peek()[slot] === text) {
    return;
  }

  const next = { ...composerDrafts.peek() };
  if (text || threadId === null) {
    next[slot] = text;
  } else {
    delete next[slot];
  }

  if (threadId && paneId) {
    delete next[draftSlot('', threadId)]; // what a closed pane left is taken up here
  }

  saveComposerDrafts(next);
}

/** Forgets what was typed in panes that are closed, and in chats that are gone. */
export function pruneComposerDrafts(isKept: (paneId: string, threadId: string | null) => boolean) {
  const drafts = composerDrafts.peek();
  const keptSlots = Object.keys(drafts).filter((slot) => {
    const [paneId, threadId] = slot.split(' ');

    return isKept(paneId, threadId === '__new__' ? null : threadId);
  });
  if (keptSlots.length !== Object.keys(drafts).length) {
    saveComposerDrafts(Object.fromEntries(keptSlots.map((slot) => [slot, drafts[slot]])));
  }
}

/** Keeps the new chat's text for the next start of the app, and in the pane's box. */
export function setDraftText(text: string, paneId = focusedPaneId.peek() ?? '') {
  draftText.value = text;
  store.set('pengy.draftText', text || null);
  setComposerDraft(paneId, null, text);
}

export async function setDraftProject(projectId: string | null, target = workspaceTarget(placeFilter.peek())) {
  changeNewChat({ projectId, folderPath: null, ...target });
  if (activeId.value === null) {
    await setOpenProject(projectId, draftTarget(focusedNewChat()));
  }
}

// A draft aimed at a removed cloud would fail on send, so it goes back to this computer.
onPlacesRemoved((placeIds) => {
  for (const [paneId, draft] of Object.entries(newChats.peek())) {
    if (draft.placeId && placeIds.includes(draft.placeId)) {
      changeNewChat({ placeId: null, workspaceId: workspaceForPlace(null), projectId: null }, paneId);
    }
  }
});

/** Incremented whenever the UI wants the chat composer focused (e.g. clicking New chat even when already on a draft). */
export const composerFocusTick = signal(0);

const isNewChat = (value: unknown): value is NewChat =>
  !!value && typeof value === 'object' && ((value as NewChat).mode === 'work' || (value as NewChat).mode === 'code');

keepPerPane('newChat', {
  read: (paneId) => ({
    picks: newChats.peek()[paneId],
    drafts: Object.fromEntries(
      Object.entries(composerDrafts.peek()).flatMap(([slot, text]) => (slot.startsWith(`${paneId} `) ? [[slot.slice(paneId.length + 1), text]] : []))
    )
  }),
  write: (paneId, saved) => {
    const { picks, drafts } = (saved ?? {}) as { picks?: unknown; drafts?: unknown };
    if (isNewChat(picks)) {
      changeNewChat(picks, paneId);
    }

    if (drafts && typeof drafts === 'object') {
      const given = Object.entries(drafts).flatMap(([key, text]) => (typeof text === 'string' ? [[`${paneId} ${key}`, text]] : []));
      saveComposerDrafts({ ...composerDrafts.peek(), ...Object.fromEntries(given) });
    }
  }
});

// A closed split pane has nothing left to write. Not before the panes are back after a reload: until then none are listed.
effect(() => {
  const open = new Set(openPanes.value.map((pane) => pane.paneId));
  if (!open.size) {
    return;
  }

  const kept = Object.entries(newChats.peek()).filter(([paneId]) => open.has(paneId));
  if (kept.length !== Object.keys(newChats.peek()).length) {
    newChats.value = Object.fromEntries(kept);
    windowStore.set(NEW_CHATS_KEY, JSON.stringify(newChats.value));
  }

  // Text typed in a closed pane for a chat is not thrown away: the next pane to open that chat finds it. Not when a pane it
  // was moved to has it already.
  const drafts = composerDrafts.peek();
  const isHeldOpen = (threadId: string, text: string) =>
    Object.entries(drafts).some(([slot, held]) => held === text && slot.endsWith(` ${threadId}`) && open.has(slot.split(' ')[0]));
  const orphaned = Object.entries(drafts).filter(([slot, text]) => {
    const [paneId, threadId] = slot.split(' ');

    return text && paneId && !open.has(paneId) && threadId !== '__new__' && drafts[draftSlot('', threadId)] === undefined && !isHeldOpen(threadId, text);
  });
  if (orphaned.length) {
    saveComposerDrafts({ ...drafts, ...Object.fromEntries(orphaned.map(([slot, text]) => [draftSlot('', slot.split(' ')[1]), text])) });
  }

  pruneComposerDrafts((paneId) => !paneId || open.has(paneId));
});
