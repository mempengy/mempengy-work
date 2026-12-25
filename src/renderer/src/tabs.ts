import { effect, signal } from '@preact/signals';
import { isArtifactKind, type ArtifactKind } from '../../shared/artifact-kinds';
import { isRecord } from '../../shared/guards';
import { windowStore } from '@/lib/store';
import { keepPerPane, openPanes, paneFor } from './state/pane-workspace';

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
  | { kind: 'diff'; id: string; start: string; end: string; path: string };

/** Kinds that were renamed, by the kind a saved layout may still hold. 'moderator' became the facilitator's log, which then became a tab of the huddle. */
const RENAMED_KINDS: Record<string, string> = {
  moderator: 'contrib:huddle.facilitator',
  facilitatorLog: 'contrib:huddle.facilitator',
  expertLog: 'contrib:huddle.expert',
  experts: 'contrib:huddle'
};

/** A tab that views an artifact: its `id` is the artifact's. */
export type ArtifactTab = Extract<CoreTab, { kind: ArtifactKind }>;
export const isArtifactTab = (tab: Tab): tab is ArtifactTab => isArtifactKind(tab.kind);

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
  const keep = (tab: Tab) => !isArtifactTab(tab) || docIds.has(tab.id);
  if (layout.open.every(keep) && layout.closed.every(keep)) {
    return layout;
  }

  const open = layout.open.filter(keep);
  const first = open.length ? keyOf(open[0]) : null;
  const active = layout.active && open.some((other) => keyOf(other) === layout.active) ? layout.active : first;

  return { open, active, closed: layout.closed.filter(keep) };
}

// ---- store: one layout per split pane and chat, and the one each chat was last left with ----

const KEY = (thread: string) => `pengy.tabs.${thread}`;
const SLOTS_KEY = 'pengy.paneTabs';

/** How each chat was last left, in whatever split pane. Remembered across restarts; a pane new to a chat starts from it. */
export const layouts = signal<Record<string, Layout>>({});

/** Each split pane's tabs for the chat in it, so two panes on one chat can show two things. Kept for this window across a reload. */
const slotLayouts = signal<Record<string, Layout>>(windowStore.json(SLOTS_KEY, {}));

const slotOf = (paneId: string, thread: string) => `${paneId} ${thread}`;

function putSlotLayouts(next: Record<string, Layout>) {
  slotLayouts.value = next;
  windowStore.set(SLOTS_KEY, JSON.stringify(next));
}

// A closed split pane has nothing left to remember. Not before the panes are back after a reload: until then none are listed.
effect(() => {
  const open = new Set(openPanes.value.map((pane) => pane.paneId));
  const slots = slotLayouts.peek();
  if (open.size && Object.keys(slots).some((slot) => !open.has(slot.slice(0, slot.indexOf(' '))))) {
    putSlotLayouts(Object.fromEntries(Object.entries(slots).filter(([slot]) => open.has(slot.slice(0, slot.indexOf(' '))))));
  }
});

keepPerPane('tabs', {
  read: (paneId) => {
    const prefix = `${paneId} `;

    return Object.fromEntries(
      Object.entries(slotLayouts.peek()).flatMap(([slot, layout]) => (slot.startsWith(prefix) ? [[slot.slice(prefix.length), layout]] : []))
    );
  },
  write: (paneId, saved) => {
    if (!isRecord(saved)) {
      return;
    }

    const given = Object.entries(saved).flatMap(([thread, raw]) => {
      const layout = parseLayout(raw);

      return layout ? [[slotOf(paneId, thread), layout]] : [];
    });
    putSlotLayouts({ ...slotLayouts.peek(), ...Object.fromEntries(given) });
  }
});

/** Keys of the tabs the agent wrote to while the user was on another one, per chat. Not saved: a restart starts clean. */
export const unreadTabs = signal<Record<string, string[]>>({});

/** A tab stops being unread once a split pane makes it the active one, or no pane has it open any more. */
function dropSeen(thread: string, layout: Layout, paneId: string | null | undefined) {
  const unread = unreadTabs.value[thread];
  const isOpen = (key: string) => layout.open.some((tab) => keyOf(tab) === key) || isTabOpenElsewhere(thread, key, paneId);
  const kept = unread?.filter((key) => key !== layout.active && isOpen(key));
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

  // The huddle's tabs became tabs of the feature, and the saved layouts still say the old kinds.
  const named: Record<string, unknown> = { ...tagged, kind: RENAMED_KINDS[tagged.kind as string] ?? tagged.kind };
  const tab = named.kind === 'browser' && !named.id ? { ...named, id: 'legacy' } : named;

  return tab as Tab; // only the tag is checked: a layout is the app's own earlier save, not outside input
}

const isTab = (tab: Tab | null): tab is Tab => tab !== null;

/** A layout as saved, checked: null when it is not one. */
function parseLayout(j: unknown): Layout | null {
  if (!isRecord(j) || !Array.isArray(j.open) || !Array.isArray(j.closed)) {
    return null;
  }

  const open = j.open.map(migrateTab).filter(isTab);
  const savedActive = typeof j.active === 'string' ? j.active : null;
  let active = savedActive === 'browser' ? 'browser:legacy' : savedActive;
  if (active && !open.some((tab: Tab) => keyOf(tab) === active)) {
    active = open.length ? keyOf(open[open.length - 1]) : null;
  }

  return { open, active, closed: j.closed.map(migrateTab).filter(isTab) };
}

const read = (thread: string): Layout | null => {
  try {
    const raw = globalThis.localStorage?.getItem(KEY(thread));

    return raw ? parseLayout(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
};

/** True if this chat has a saved layout, so we do not apply "open the newest document" defaults over the user's choices. */
export const hasLayout = (thread: string) => {
  const layout = layouts.value[thread] ?? read(thread);

  return !!layout && (layout.open.length > 0 || layout.closed.length > 0); // a blank layout is the same as none
};

const chatLayoutOf = (thread: string) => layouts.value[thread] ?? read(thread) ?? emptyLayout();

/** The tabs of a chat in one split pane; with no pane named, in the one `paneFor` picks. */
export function layoutOf(thread: string | null, paneId = paneFor(thread)): Layout {
  if (!thread) {
    return emptyLayout();
  }

  return (paneId ? slotLayouts.value[slotOf(paneId, thread)] : undefined) ?? chatLayoutOf(thread);
}

/** A pane that starts showing a chat takes the tabs it was last left with, and from then on goes its own way. */
export function adoptTabs(paneId: string, thread: string | null) {
  if (thread && !slotLayouts.peek()[slotOf(paneId, thread)]) {
    putSlotLayouts({ ...slotLayouts.peek(), [slotOf(paneId, thread)]: chatLayoutOf(thread) });
  }
}

function saveChatLayout(thread: string, next: Layout) {
  layouts.value = { ...layouts.value, [thread]: next };
  try {
    globalThis.localStorage?.setItem(KEY(thread), JSON.stringify(next));
  } catch {
    /* storage full or unavailable: the layout just will not survive a restart */
  }
}

/** Changes a chat's tabs in one split pane (by default the one `paneFor` picks). The chat remembers them as how it was last left. */
export function update(thread: string, change: (layout: Layout) => Layout, paneId = paneFor(thread)) {
  const cur = layoutOf(thread, paneId);
  const next = change(cur);
  if (next === cur) {
    return;
  } // nothing changed: do not save a layout the user never made

  if (paneId) {
    putSlotLayouts({ ...slotLayouts.peek(), [slotOf(paneId, thread)]: next });
  }

  saveChatLayout(thread, next);
  dropSeen(thread, next, paneId);
}

/** Whether another split pane of this window still has the tab open, so that what it shows must stay. */
export function isTabOpenElsewhere(thread: string, key: string, paneId: string | null | undefined) {
  return openPanes.value.some(
    (pane) => pane.threadId === thread && pane.paneId !== paneId && layoutOf(thread, pane.paneId).open.some((tab) => keyOf(tab) === key)
  );
}

/** Changes a chat's tabs in every split pane, as when what a tab shows is gone or renamed. */
function updateEverywhere(thread: string, change: (layout: Layout) => Layout) {
  const slots = slotLayouts.peek();
  const ownSlots = Object.keys(slots).filter((slot) => slot.slice(slot.indexOf(' ') + 1) === thread);
  const changed = Object.fromEntries(ownSlots.map((slot) => [slot, change(slots[slot])]).filter(([slot, next]) => next !== slots[slot as string]));
  if (Object.keys(changed).length) {
    putSlotLayouts({ ...slots, ...changed });
  }

  const chatLayout = chatLayoutOf(thread);
  const next = change(chatLayout);
  if (next !== chatLayout) {
    saveChatLayout(thread, next);
  }
}

export const openTab = (thread: string, tab: Tab, activate = true, paneId = paneFor(thread)) =>
  update(thread, (layout) => opened(layout, tab, activate), paneId);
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
export const closeTab = (thread: string, key: string, paneId = paneFor(thread)) => update(thread, (layout) => closed(layout, key), paneId);
/** A tab whose page or item is gone closes in every split pane. */
export const closeTabEverywhere = (thread: string, key: string) => updateEverywhere(thread, (layout) => closed(layout, key));
export const forgetTab = (thread: string, key: string) => updateEverywhere(thread, (layout) => forgotten(layout, key));
export const moveTab = (thread: string, key: string, before: string | null, paneId = paneFor(thread)) =>
  update(thread, (layout) => moved(layout, key, before), paneId);
export const reopenTab = (thread: string, isOffered?: (tab: Tab) => boolean, paneId = paneFor(thread)) =>
  update(thread, (layout) => reopened(layout, isOffered), paneId);
export const activateTab = (thread: string, key: string, paneId = paneFor(thread)) => update(thread, (layout) => activated(layout, key), paneId);
export function updateSideChatTitle(thread: string, id: string, title: string) {
  updateEverywhere(thread, (layout) => retitledSideChat(layout, id, title));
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
  updateEverywhere(thread, (layout) => ({ ...layout, open: layout.open.map(apply), closed: layout.closed.map(apply) }));
}

export const pruneTabs = (thread: string, docIds: Set<number>) => updateEverywhere(thread, (layout) => pruned(layout, docIds));
