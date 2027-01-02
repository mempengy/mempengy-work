import { computed, effect, signal } from '@preact/signals-react';
import type { ThreadMode } from '@mempengy/shared/events';
import { windowStore } from '@/lib/store';
import { focusedPaneId, keepPerPane, openPanes } from './state/pane-workspace';

export type NavEntry =
  | { kind: 'thread'; threadId: string; mode: ThreadMode }
  | { kind: 'draft'; mode: ThreadMode; projectId: string | null; placeId?: string | null; workspaceId?: string | null }
  | { kind: 'plugins' }
  | { kind: 'feature-page'; id: `contrib:${string}` };

export interface HistoryState {
  entries: NavEntry[];
  index: number;
}

export const HISTORY_LIMIT = 50;

export function createHistory(): HistoryState {
  return { entries: [], index: -1 };
}

export function sameEntry(left: NavEntry, right: NavEntry): boolean {
  if (left.kind !== right.kind) {
    return false;
  }

  if (left.kind === 'plugins') {
    return true;
  }

  if (left.kind === 'feature-page' && right.kind === 'feature-page') {
    return left.id === right.id;
  }

  if (left.kind === 'thread' && right.kind === 'thread') {
    return left.threadId === right.threadId && left.mode === right.mode;
  }

  if (left.kind === 'draft' && right.kind === 'draft') {
    return left.mode === right.mode && left.projectId === right.projectId && left.placeId === right.placeId && left.workspaceId === right.workspaceId;
  }

  return false;
}

export function pushHistory(state: HistoryState, entry: NavEntry, limit = HISTORY_LIMIT): HistoryState {
  const cur = state.index >= 0 ? state.entries[state.index] : undefined;
  if (cur && sameEntry(cur, entry)) {
    return state;
  }

  const kept = state.entries.slice(0, state.index + 1);
  kept.push(entry);
  const overflow = kept.length > limit ? kept.length - limit : 0;
  const entries = overflow > 0 ? kept.slice(overflow) : kept;

  return { entries, index: entries.length - 1 };
}

export function replaceHistory(state: HistoryState, entry: NavEntry): HistoryState {
  if (state.index < 0 || state.index >= state.entries.length) {
    return { entries: [entry], index: 0 };
  }

  const entries = state.entries.slice();
  entries[state.index] = entry;

  return dedupeAdjacent(entries, state.index);
}

export function resetHistory(entry: NavEntry): HistoryState {
  return { entries: [entry], index: 0 };
}

export function pruneHistoryThread(state: HistoryState, threadId: string): HistoryState {
  const kept: NavEntry[] = [];
  let nextIndex = -1;
  for (let i = 0; i < state.entries.length; i++) {
    const e = state.entries[i];
    if (e.kind === 'thread' && e.threadId === threadId) {
      continue;
    }

    const last = kept[kept.length - 1];
    if (!last || !sameEntry(last, e)) {
      kept.push(e);
    }

    if (i <= state.index) {
      nextIndex = kept.length - 1;
    }
  }

  if (!kept.length) {
    return createHistory();
  }

  return { entries: kept, index: Math.max(0, nextIndex) };
}

function dedupeAdjacent(entries: NavEntry[], index: number): HistoryState {
  const kept: NavEntry[] = [];
  let nextIndex = -1;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const last = kept[kept.length - 1];
    if (!last || !sameEntry(last, e)) {
      kept.push(e);
    }

    if (i <= index) {
      nextIndex = kept.length - 1;
    }
  }

  if (!kept.length) {
    return createHistory();
  }

  return { entries: kept, index: Math.max(0, nextIndex) };
}

export function stepHistory(
  state: HistoryState,
  delta: -1 | 1,
  isValid: (entry: NavEntry) => boolean = () => true
): { state: HistoryState; entry: NavEntry | null } {
  const { entries, index } = state;
  if (index < 0 || index >= entries.length) {
    return { state, entry: null };
  }

  let i = index + delta;
  while (i >= 0 && i < entries.length) {
    if (isValid(entries[i])) {
      if (delta < 0) {
        const nextEntries = [...entries.slice(0, i + 1), ...entries.slice(index)];

        return { state: { entries: nextEntries, index: i }, entry: entries[i] };
      }

      const nextEntries = [...entries.slice(0, index + 1), ...entries.slice(i)];

      return { state: { entries: nextEntries, index: index + 1 }, entry: entries[i] };
    }

    i += delta;
  }

  if (delta < 0) {
    return { state: { entries: entries.slice(index), index: 0 }, entry: null };
  }

  return { state: { entries: entries.slice(0, index + 1), index }, entry: null };
}

// --- Reactive app history ---

/** Each split pane has its own back and forward, as the tabs of a browser do. The buttons act on the focused one. */
const histories = signal<Record<string, HistoryState>>({});
const NO_HISTORY = createHistory();

const historyOf = (paneId: string | null) => histories.value[paneId ?? ''] ?? NO_HISTORY;

function putHistory(paneId: string | null, state: HistoryState) {
  histories.value = { ...histories.value, [paneId ?? '']: state };
}

const isNavEntry = (entry: unknown): entry is NavEntry =>
  !!entry && typeof entry === 'object' && ['thread', 'draft', 'plugins', 'feature-page'].includes((entry as { kind?: unknown }).kind as string);

/** A history as saved, checked: null when it is not one. */
function parseHistory(raw: unknown): HistoryState | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }

  const { entries, index } = raw as { entries?: unknown; index?: unknown };
  if (!Array.isArray(entries) || !entries.every(isNavEntry) || typeof index !== 'number' || index < -1 || index >= entries.length) {
    return null;
  }

  return { entries, index };
}

const HISTORIES_KEY = 'pengy.histories';

// Kept for this window across a reload, like the split itself.
histories.value = Object.fromEntries(
  Object.entries(windowStore.json<Record<string, unknown>>(HISTORIES_KEY, {})).flatMap(([paneId, raw]) => {
    const state = parseHistory(raw);

    return state ? [[paneId, state]] : [];
  })
);

effect(() => windowStore.set(HISTORIES_KEY, JSON.stringify(histories.value)));

// A closed split pane has no history left to go back through. Not before the panes are back after a reload.
effect(() => {
  const open = new Set(openPanes.value.map((pane) => pane.paneId));
  const kept = Object.entries(histories.peek()).filter(([paneId]) => open.has(paneId));
  if (open.size && kept.length !== Object.keys(histories.peek()).length) {
    histories.value = Object.fromEntries(kept);
  }
});

keepPerPane('history', {
  read: (paneId) => histories.peek()[paneId],
  write: (paneId, saved) => {
    const state = parseHistory(saved);
    if (state) {
      putHistory(paneId, state);
    }
  }
});

export const historyState = computed(() => historyOf(focusedPaneId.value));
export const canGoBack = computed(() => historyState.value.index > 0);
export const canGoForward = computed(() => historyState.value.index >= 0 && historyState.value.index < historyState.value.entries.length - 1);

export function recordNav(entry: NavEntry) {
  putHistory(focusedPaneId.value, pushHistory(historyState.value, entry));
}

export function replaceNav(entry: NavEntry, paneId = focusedPaneId.value) {
  putHistory(paneId, replaceHistory(historyOf(paneId), entry));
}

export function resetNav(entry: NavEntry) {
  putHistory(focusedPaneId.value, resetHistory(entry));
}

/** The first place of a split pane that has been nowhere yet. */
export function startNav(entry: NavEntry) {
  if (historyState.value.index < 0) {
    resetNav(entry);
  }
}

export function pruneNavThread(threadId: string) {
  histories.value = Object.fromEntries(Object.entries(histories.value).map(([paneId, state]) => [paneId, pruneHistoryThread(state, threadId)]));
}

export function stepNav(delta: -1 | 1, isValid?: (entry: NavEntry) => boolean): NavEntry | null {
  const { state, entry } = stepHistory(historyState.value, delta, isValid);
  putHistory(focusedPaneId.value, state);

  return entry;
}
