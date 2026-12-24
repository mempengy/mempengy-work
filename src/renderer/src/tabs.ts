import { signal } from '@preact/signals';
import { isRecord } from '../../shared/guards';

/** What the right pane can show. Documents exist whether or not they are open; a tab is just a view of one. */
export type CoreTab =
  | { kind: 'doc'; id: number }
  | { kind: 'flow'; id: number }
  | { kind: 'a2ui'; id: number }
  | { kind: 'html'; id: number }
  | { kind: 'office'; id: number }
  | { kind: 'browser'; id: string; url?: string; title?: string }
  | { kind: 'artifacts' }
  | { kind: 'files' }
  | { kind: 'changes' }
  | { kind: 'jobs' }
  | { kind: 'sideChats' }
  | { kind: 'sideChat'; id: string; title?: string }
  | { kind: 'file'; id: string }
  | { kind: 'trace'; id: string }
  | { kind: 'facilitatorLog' }
  | { kind: 'experts' }
  | { kind: 'expertLog'; id: string; title?: string }
  | { kind: 'diff'; id: string; start: string; end: string; path: string };

/** A tab a `contrib/` feature adds. Its kind starts with `contrib:`, so the features need no member of their own here. */
export interface ContribTab {
  kind: `contrib:${string}`;
  id?: string;
  title?: string;
}
export type Tab = CoreTab | ContribTab;
export const isContribTab = (tab: Tab): tab is ContribTab => tab.kind.startsWith('contrib:');

type BrowserTab = Extract<Tab, { kind: 'browser' }>;

/** The tab's identity: one per kind when it has no id (files, changes, experts…), else one per kind and id. */
export function keyOf(tab: Tab): string {
  return 'id' in tab && tab.id !== undefined ? `${tab.kind}:${tab.id}` : tab.kind;
}

export interface Layout {
  open: Tab[];
  active: string | null;
  closed: Tab[]; // most recently closed first
}
export const emptyLayout = (): Layout => ({ open: [], active: null, closed: [] });

const MAX_CLOSED = 10;

// ---- pure transitions (tested without a UI) ----

/** Open a tab (or just focus it if already open). Opening removes it from the recently closed list. */
export function opened(layout: Layout, tab: Tab, activate = true): Layout {
  const key = keyOf(tab);
  const open = layout.open.some((other) => keyOf(other) === key) ? layout.open : [...layout.open, tab];

  return { open, active: activate || layout.active === null ? key : layout.active, closed: layout.closed.filter((other) => keyOf(other) !== key) };
}

/** Close a tab. If it was active, the neighbour to its right (else left) takes over. */
export function closed(layout: Layout, key: string): Layout {
  const i = layout.open.findIndex((other) => keyOf(other) === key);
  if (i < 0) {
    return layout;
  }

  const open = layout.open.filter((_, j) => j !== i);
  const neighbour = open.length ? keyOf(open[Math.min(i, open.length - 1)]) : null;
  const active = layout.active !== key ? layout.active : neighbour;

  return { open, active, closed: [layout.open[i], ...layout.closed.filter((other) => keyOf(other) !== key)].slice(0, MAX_CLOSED) };
}

/** Remove a tab entirely, including the recently-closed list (used when its underlying item is deleted). */
export function forgotten(layout: Layout, key: string): Layout {
  const open = layout.open.filter((tab) => keyOf(tab) !== key);
  const closed = layout.closed.filter((tab) => keyOf(tab) !== key);
  if (open.length === layout.open.length && closed.length === layout.closed.length) {
    return layout;
  }

  const removedAt = layout.open.findIndex((tab) => keyOf(tab) === key);
  const neighbour = open.length ? keyOf(open[Math.max(0, Math.min(removedAt, open.length - 1))]) : null;
  const active = layout.active === key ? neighbour : layout.active;

  return { open, active, closed };
}

/** Move an open tab to just before another open tab, or to the end when `before` is null. A move that changes nothing returns the same layout. */
export function moved(layout: Layout, key: string, before: string | null): Layout {
  const from = layout.open.findIndex((tab) => keyOf(tab) === key);
  if (from < 0 || key === before) {
    return layout;
  }

  const rest = layout.open.filter((_, i) => i !== from);
  const to = before === null ? rest.length : rest.findIndex((tab) => keyOf(tab) === before);
  if (to < 0) {
    return layout;
  }

  const open = [...rest.slice(0, to), layout.open[from], ...rest.slice(to)];

  return open.every((tab, i) => tab === layout.open[i]) ? layout : { ...layout, open };
}

/** Reopen the most recently closed tab that the pane may offer now. The ones it may not stay closed. */
export function reopened(layout: Layout, isOffered: (tab: Tab) => boolean = () => true): Layout {
  const tab = layout.closed.find(isOffered);

  return tab ? opened(layout, tab) : layout;
}

export const activated = (layout: Layout, key: string): Layout => (layout.open.some((other) => keyOf(other) === key) ? { ...layout, active: key } : layout);

export function retitledSideChat(layout: Layout, id: string, title: string): Layout {
  let changed = false;
  const apply = (tab: Tab): Tab => {
    if (tab.kind !== 'sideChat' || tab.id !== id || tab.title === title) {
      return tab;
    }

    changed = true;

    return { ...tab, title };
  };

  const open = layout.open.map(apply);
  const closed = layout.closed.map(apply);

  return changed ? { ...layout, open, closed } : layout;
}

/** Forget document/flow/a2ui/html/office tabs whose artifact no longer exists. */
export function pruned(layout: Layout, docIds: Set<number>): Layout {
  const keep = (tab: Tab) =>
    (tab.kind !== 'doc' && tab.kind !== 'flow' && tab.kind !== 'a2ui' && tab.kind !== 'html' && tab.kind !== 'office') || docIds.has(tab.id);
  if (layout.open.every(keep) && layout.closed.every(keep)) {
    return layout;
  }

  const open = layout.open.filter(keep);
  const first = open.length ? keyOf(open[0]) : null;
  const active = layout.active && open.some((other) => keyOf(other) === layout.active) ? layout.active : first;

  return { open, active, closed: layout.closed.filter(keep) };
}

// ---- store: one layout per chat, remembered across restarts ----

const KEY = (thread: string) => `pengy.tabs.${thread}`;

export const layouts = signal<Record<string, Layout>>({});

/** Keys of the tabs the agent wrote to while the user was on another one, per chat. Not saved: a restart starts clean. */
export const unreadTabs = signal<Record<string, string[]>>({});

/** A tab stops being unread once it is the active one, or is no longer open. */
function dropSeen(thread: string, layout: Layout) {
  const unread = unreadTabs.value[thread];
  const kept = unread?.filter((key) => key !== layout.active && layout.open.some((tab) => keyOf(tab) === key));
  if (kept && kept.length !== unread.length) {
    unreadTabs.value = { ...unreadTabs.value, [thread]: kept };
  }
}

export const isUnread = (thread: string | null, key: string) => !!thread && !!unreadTabs.value[thread]?.includes(key);

/**
 * Layouts saved by older versions: the tag was called `k`, and before there were several browser tabs a
 * browser tab had no id. Entries without any tag would draw an empty tab, so they come back as null.
 */
function migrateTab(raw: unknown): Tab | null {
  if (!isRecord(raw)) {
    return null;
  }

  const { k, ...rest } = raw;
  const renamed = typeof k === 'string' ? { ...rest, kind: k } : null;
  const tagged: Record<string, unknown> | null = typeof raw.kind === 'string' ? raw : renamed;
  if (!tagged || tagged.kind === 'jobLog') {
    return null;
  }

  // 'moderator' was renamed when the facilitator's work log and the experts' got their own kinds.
  const named = tagged.kind === 'moderator' ? { ...tagged, kind: 'facilitatorLog' } : tagged;
  const tab = named.kind === 'browser' && !named.id ? { ...named, id: 'legacy' } : named;

  return tab as Tab; // only the tag is checked: a layout is the app's own earlier save, not outside input
}

const isTab = (tab: Tab | null): tab is Tab => tab !== null;

const read = (thread: string): Layout | null => {
  try {
    const raw = globalThis.localStorage?.getItem(KEY(thread));
    const j = raw ? JSON.parse(raw) : null;
    if (!j || !Array.isArray(j.open) || !Array.isArray(j.closed)) {
      return null;
    }

    const open = j.open.map(migrateTab).filter(isTab);
    let active = j.active === 'browser' ? 'browser:legacy' : (j.active ?? null);
    if (active && !open.some((tab: Tab) => keyOf(tab) === active)) {
      active = open.length ? keyOf(open[open.length - 1]) : null;
    }

    return { open, active, closed: j.closed.map(migrateTab).filter(isTab) };
  } catch {
    return null;
  }
};

/** True if this chat has a saved layout, so we do not apply "open the newest document" defaults over the user's choices. */
export const hasLayout = (thread: string) => {
  const layout = layouts.value[thread] ?? read(thread);

  return !!layout && (layout.open.length > 0 || layout.closed.length > 0); // a blank layout is the same as none
};

export function layoutOf(thread: string | null): Layout {
  if (!thread) {
    return emptyLayout();
  }

  return layouts.value[thread] ?? read(thread) ?? emptyLayout();
}

export function update(thread: string, change: (layout: Layout) => Layout) {
  const cur = layoutOf(thread);
  const next = change(cur);
  if (next === cur) {
    return;
  } // nothing changed: do not save a layout the user never made

  layouts.value = { ...layouts.value, [thread]: next };
  dropSeen(thread, next);
  try {
    globalThis.localStorage?.setItem(KEY(thread), JSON.stringify(next));
  } catch {
    /* storage full or unavailable: the layout just will not survive a restart */
  }
}

export const openTab = (thread: string, tab: Tab, activate = true) => update(thread, (layout) => opened(layout, tab, activate));
/**
 * Adds tabs for what the agent just wrote, oldest first. A user with a tab on screen stays on it, and the written tabs are
 * marked unread. Otherwise the newest one takes focus. Returns true in that case: the caller then opens the pane.
 */
export function addWritten(thread: string, tabs: Tab[], isPaneShown: boolean): boolean {
  const isReading = isPaneShown && layoutOf(thread).active !== null;
  for (const tab of tabs) {
    openTab(thread, tab, false);
  }

  const newest = tabs.at(-1);
  if (!isReading && newest) {
    activateTab(thread, keyOf(newest));
  }

  const { active } = layoutOf(thread);
  const unread = new Set([...(unreadTabs.value[thread] ?? []), ...tabs.map(keyOf)]);
  unread.delete(active ?? '');
  unreadTabs.value = { ...unreadTabs.value, [thread]: [...unread] };

  return !isReading;
}
export const closeTab = (thread: string, key: string) => update(thread, (layout) => closed(layout, key));
export const forgetTab = (thread: string, key: string) => update(thread, (layout) => forgotten(layout, key));
export const moveTab = (thread: string, key: string, before: string | null) => update(thread, (layout) => moved(layout, key, before));
export const reopenTab = (thread: string, isOffered?: (tab: Tab) => boolean) => update(thread, (layout) => reopened(layout, isOffered));
export const activateTab = (thread: string, key: string) => update(thread, (layout) => activated(layout, key));
export function updateSideChatTitle(thread: string, id: string, title: string) {
  update(thread, (layout) => retitledSideChat(layout, id, title));
}
/** Remember a browser tab's latest URL and title, so it can be reopened and labelled. */
export function patchBrowser(thread: string, id: string, patch: { url?: string; title?: string }) {
  const isThisTab = (tab: Tab): tab is BrowserTab => tab.kind === 'browser' && tab.id === id;
  const layout = layoutOf(thread);
  const cur = [...layout.open, ...layout.closed].find(isThisTab);
  if (!cur || ((patch.url === undefined || patch.url === cur.url) && (patch.title === undefined || patch.title === cur.title))) {
    return;
  }

  const apply = (tab: Tab): Tab => (isThisTab(tab) ? { ...tab, ...patch } : tab);
  update(thread, (layout) => ({ ...layout, open: layout.open.map(apply), closed: layout.closed.map(apply) }));
}

export const pruneTabs = (thread: string, docIds: Set<number>) => update(thread, (layout) => pruned(layout, docIds));
