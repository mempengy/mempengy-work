import { computed, signal } from '@preact/signals';
import type { ThreadMode } from '../../shared/events';

export type NavEntry =
  { kind: 'thread'; threadId: string; mode: ThreadMode } | { kind: 'draft'; mode: ThreadMode; projectId: string | null } | { kind: 'plugins' };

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

  if (left.kind === 'thread' && right.kind === 'thread') {
    return left.threadId === right.threadId && left.mode === right.mode;
  }

  if (left.kind === 'draft' && right.kind === 'draft') {
    return left.mode === right.mode && left.projectId === right.projectId;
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

export const historyState = signal<HistoryState>(createHistory());
export const canGoBack = computed(() => historyState.value.index > 0);
export const canGoForward = computed(() => historyState.value.index >= 0 && historyState.value.index < historyState.value.entries.length - 1);

export function recordNav(entry: NavEntry) {
  historyState.value = pushHistory(historyState.value, entry);
}

export function replaceNav(entry: NavEntry) {
  historyState.value = replaceHistory(historyState.value, entry);
}

export function resetNav(entry: NavEntry) {
  historyState.value = resetHistory(entry);
}

export function pruneNavThread(threadId: string) {
  historyState.value = pruneHistoryThread(historyState.value, threadId);
}

export function stepNav(delta: -1 | 1, isValid?: (entry: NavEntry) => boolean): NavEntry | null {
  const { state, entry } = stepHistory(historyState.value, delta, isValid);
  historyState.value = state;

  return entry;
}
