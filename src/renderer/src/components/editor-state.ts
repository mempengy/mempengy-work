import { signal } from '@preact/signals';
import { api } from '@/api';
import type { OfficeLiveRequest } from '../../../shared/office';

// What the editors share with the rest of the app. It lives apart from them so the app does not load an editor just to read it.

export const historyOpen = signal(false);
export const flowHistoryOpen = signal(false);
/** The open document's list of headings: whether there is one to show, and whether the pane is wide enough to keep it beside the text. */
export const outlineListed = signal(false);
export const outlineRail = signal(false);
/** Narrow pane: the list is open over the text. Wide pane: the user has put it away. */
export const outlineOpen = signal(false);
export const outlineHidden = signal(false);
/** The document the user has just made: its title takes the cursor once it is on screen. */
export const titleToFocus = signal<number | null>(null);
/** Bumped when the agent may have changed an artifact. */
export const artifactTick = signal(0);

const flushers = new Set<() => Promise<void>>();

/** An open editor says how to write its unsaved changes to the store now. Returns how to take that back. */
export function onFlushEditors(flush: () => Promise<void>): () => void {
  flushers.add(flush);

  return () => void flushers.delete(flush);
}

/** Saves what is unsaved in every open editor. One that cannot save says so itself, and does not hold up the rest. */
export const flushEditors = async () => void (await Promise.allSettled([...flushers].map((flush) => flush())));

let answer: ((request: OfficeLiveRequest) => Promise<unknown>) | null = null;

/** Set by the mounted Office pane: answers the agent's tools, so their edit shows in the open editor. */
export const setOfficeAnswer = (handler: ((request: OfficeLiveRequest) => Promise<unknown>) | null) => void (answer = handler);

// Registered at start-up, not with the editor, so a request from the agent is always answered (with nothing when no editor is open).
window.pengy?.on('office:live', async (request) => {
  const value = await answer?.(request).catch((e) => void console.error('Live edit failed', e));
  void api.office.liveReply(request.rid, value ?? null);
});
