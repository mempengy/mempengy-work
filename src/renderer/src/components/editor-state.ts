import { signal } from '@preact/signals';
import { api } from '@/api';
import { store } from '@/lib/store';
import type { OfficeLiveRequest } from '../../../shared/office';

// What the editors share with the rest of the app. It lives apart from them so the app does not load an editor just to read it.

/** The document the user has just made: its title takes the cursor once it is on screen. */
export const titleToFocus = signal<number | null>(null);
/** Bumped when the agent may have changed an artifact. */
export const artifactTick = signal(0);

const READ_ONLY_KEY = 'pengy.readOnlyDocs';

/** The documents the user has set to Read only. Every other document is in Editing. */
export const readOnlyDocs = signal<ReadonlySet<number>>(new Set(store.json<number[]>(READ_ONLY_KEY, [])));

// Set in another window: the same here, at once.
globalThis.addEventListener?.('storage', (e: StorageEvent) => {
  if (e.key === READ_ONLY_KEY) {
    readOnlyDocs.value = new Set(store.json<number[]>(READ_ONLY_KEY, []));
  }
});

export function setReadOnly(docId: number, isReadOnly: boolean) {
  const next = new Set(readOnlyDocs.value);
  if (isReadOnly) {
    next.add(docId);
    void flushEditors(); // what was typed just before the switch is still saved
  } else {
    next.delete(docId);
  }

  readOnlyDocs.value = next;
  store.set(READ_ONLY_KEY, JSON.stringify([...next]));
}

const flushers = new Set<() => Promise<void>>();

/** An open editor says how to write its unsaved changes to the store now. Returns how to take that back. */
export function onFlushEditors(flush: () => Promise<void>): () => void {
  flushers.add(flush);

  return () => void flushers.delete(flush);
}

/** Saves what is unsaved in every open editor. One that cannot save says so itself, and does not hold up the rest. */
export const flushEditors = async () => void (await Promise.allSettled([...flushers].map((flush) => flush())));

type SavedListener = (threadId: string, docId: number, savedBy: object) => void;

const savedListeners = new Set<SavedListener>();

/** An open editor hears when an editor of the same document in another split pane has saved it, to show what it saved. */
export function onDocSaved(listener: SavedListener): () => void {
  savedListeners.add(listener);

  return () => void savedListeners.delete(listener);
}

/** Tells the other editors of a document that `savedBy`, an editor's own token, has just saved it. */
export function tellDocSaved(threadId: string, docId: number, savedBy: object) {
  for (const listener of savedListeners) {
    listener(threadId, docId, savedBy);
  }
}

/** Stands for an editor in another window, which saved the document. */
const OTHER_WINDOW = {};

window.pengy?.on('artifact:saved', ({ threadId, docId }) => tellDocSaved(threadId, docId, OTHER_WINDOW));

type OfficeAnswerer = (request: OfficeLiveRequest) => Promise<unknown>;

const officeAnswerers = new Set<OfficeAnswerer>();

/**
 * A mounted Office pane answers the agent's tools for its own document, so their edit shows in the open editor. It answers `null`
 * for any other document. Returns how to take that back.
 */
export function onOfficeRequest(answerRequest: OfficeAnswerer): () => void {
  officeAnswerers.add(answerRequest);

  return () => void officeAnswerers.delete(answerRequest);
}

async function answerOfficeRequest(request: OfficeLiveRequest): Promise<unknown> {
  for (const answerRequest of officeAnswerers) {
    const value = await answerRequest(request);
    if (value !== null) {
      return value;
    }
  }

  return null;
}

// Registered at start-up, not with the editor, so a request from the agent is always answered (with nothing when no editor is open).
window.pengy?.on('office:live', async (request) => {
  const value = await answerOfficeRequest(request).catch((e) => void console.error('Live edit failed', e));
  void api.office.liveReply(request.rid, value ?? null);
});
