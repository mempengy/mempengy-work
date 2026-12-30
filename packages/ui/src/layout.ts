import { computed, effect, signal, untracked } from '@preact/signals-react';
import { windowStore } from '@/lib/store';
import { renderSurface } from './surface';
import { focusedPaneId, keepPerPane, newChatStarted, openPanes, paneFor, topLeftPaneId } from './state/pane-workspace';

const load = (key: string, fallback: number) => {
  const value = Number(localStorage.getItem(key));

  return value > 0 ? value : fallback;
};

export const SIDEBAR = { min: 200, max: 420, def: 256 };
export const PANE = { min: 320, max: 1400, def: 640 };
export const CHAT_MIN = 400;
const WEB_SIDEBAR_MIN = 232;
const HAS_TRAFFIC_LIGHTS = typeof window !== 'undefined' && window.pengy?.platform === 'darwin';

/** Left inset clearing the macOS traffic lights in the hiddenInset titlebar (12px on Web / non-macOS). */
export const TRAFFIC_LIGHT_W = HAS_TRAFFIC_LIGHTS ? 84 : 12;
/** Minimum sidebar width: web reserves extra room for the top-left brand alongside the nav controls. */
export const sidebarMinW = () => (renderSurface() === 'web' ? WEB_SIDEBAR_MIN : SIDEBAR.min);

/** Chat header left padding when the sidebar is collapsed, clearing traffic lights (or web brand mark) + anchored window nav cluster. */
export function headerCollapsedPl(): number {
  if (HAS_TRAFFIC_LIGHTS) {
    return 184;
  }

  return renderSurface() === 'web' ? 152 : 112;
}
/** Header right padding when it reaches the window's right edge, clearing the anchored right-pane toggle button. */
export const HEADER_RIGHT_CLEARANCE = 44;
/** Below this viewport width the sidebar and right pane float over the chat as drawers instead of squeezing it. */
export const OVERLAY_BELOW = 600;
/** Edge left uncovered by a drawer so the chat stays visible (and clickable) behind it. */
const DRAWER_GAP = 48;

/** Reactive viewport width: clamps and fit checks re-run on window resize. */
export const vw = signal(innerWidth);
/** True while the OS window is being resized: disables width transitions so panes track the window edge without lagging. */
export const windowResizing = signal(false);
let resizeTimer: number | undefined;
addEventListener('resize', () => {
  windowResizing.value = true;
  vw.value = innerWidth;
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => (windowResizing.value = false), 120);
});

export const sidebarW = signal(load('pengy.sidebarW', SIDEBAR.def));
export const paneW = signal(load('pengy.paneW', PANE.def));
/** True while a pane divider is being dragged: transitions off, native view hidden. */
export const dragging = signal(false);
/** True while the pointer is over a divider, so work a drag needs can start early. */
export const resizeIntent = signal(false);

effect(() => localStorage.setItem('pengy.sidebarW', String(sidebarW.value)));
effect(() => localStorage.setItem('pengy.paneW', String(paneW.value)));

/** True when the sidebar and pane are drawers over the chat. */
export const overlayMode = () => vw.value < OVERLAY_BELOW;

/** Sidebar open state (⌘B / header button). Not persisted: reloads default to open. */
export const sidebarOpen = signal(true);

/** Widest the sidebar may be: never starves the chat, and leaves room for the pane's minimum when it is open. */
export const sidebarMaxW = () =>
  overlayMode()
    ? Math.max(sidebarMinW(), Math.min(SIDEBAR.max, vw.value - DRAWER_GAP))
    : Math.max(sidebarMinW(), Math.min(SIDEBAR.max, vw.value - CHAT_MIN - (sidePaneOpen.value ? PANE.min : 0)));
/** Effective sidebar width while drawn: the user's width, clamped to what the viewport allows. */
export const effSidebarW = () => Math.max(sidebarMinW(), Math.min(sidebarW.value, sidebarMaxW()));
/** Widest the right pane may be: leaves room for the sidebar (if open) and the chat minimum. */
export const paneMaxW = () =>
  overlayMode()
    ? Math.min(PANE.max, vw.value - DRAWER_GAP)
    : Math.max(PANE.min, Math.min(PANE.max, vw.value - (sidebarOpen.value ? effSidebarW() : 0) - CHAT_MIN));

/** Can sidebar + chat minimum + pane minimum all fit in the viewport right now? */
const bothFit = () => effSidebarW() + CHAT_MIN + PANE.min <= vw.value;

export const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));

/** Count of open HTML overlays over the whole window (dialogs). A native view (a web page) paints above HTML, so it hides while this is > 0. */
export const overlays = signal(0);

/**
 * Tabs with a native view, with a menu open over them, by tab id: only that tab's native view hides. A menu in another split pane leaves
 * the page in this one alone.
 */
export const menusOverNativeView = signal<Record<string, number>>({});

/** Notes a menu opening over such a tab (+1) or going away (-1). */
export function countMenuOverNativeView(tabId: string, change: 1 | -1) {
  const count = (menusOverNativeView.peek()[tabId] ?? 0) + change;
  const next = { ...menusOverNativeView.peek() };
  if (count > 0) {
    next[tabId] = count;
  } else {
    delete next[tabId];
  }

  menusOverNativeView.value = next;
}

const PANE_KEY = (thread: string) => `pengy.pane.${thread}`;
/** A chat not yet started has nothing to remember, but its pane still toggles. */
const NEW_CHAT = '__draft__';
const SLOTS_KEY = 'pengy.paneSlots';

/** What has been opened or closed since start-up, by chat: how each chat was last left, in whatever split pane. */
const openByChat = signal<Record<string, boolean>>({});

/**
 * The same, for each split pane and the chat in it. Two panes on one chat open and close apart, and a pane that goes back to a chat
 * finds it as it left it. Kept for this window across a reload, like the split itself.
 */
const openBySlot = signal<Record<string, boolean>>(windowStore.json(SLOTS_KEY, {}));
/** Right pane expanded to fill the split pane's width (not OS fullscreen). Session-only so reloads never hide the chat. */
const fullWidthBySlot = signal<Record<string, boolean>>({});

const slotOf = (paneId: string | null, thread: string | null) => `${paneId ?? ''} ${thread ?? NEW_CHAT}`;

const isRememberedOpen = (thread: string) => {
  try {
    return localStorage.getItem(PANE_KEY(thread)) === '1';
  } catch {
    return false; // storage unavailable: stay collapsed
  }
};

const isChatShown = (thread: string | null) => openByChat.value[thread ?? NEW_CHAT] ?? (!!thread && isRememberedOpen(thread));

/**
 * Right pane: collapsed by default; after that, whatever the user (or the agent showing something) last left it as in this split
 * pane. A pane that has not had the chat before shows it as the chat was last left. With no pane named, the one `paneFor` picks.
 */
export const isPaneShown = (thread: string | null, paneId = paneFor(thread)) => openBySlot.value[slotOf(paneId, thread)] ?? isChatShown(thread);

export const isPaneFullWidth = (thread: string | null, paneId = paneFor(thread)) =>
  isPaneShown(thread, paneId) && !!fullWidthBySlot.value[slotOf(paneId, thread)];

/** A pane that starts showing a chat takes how the chat was last left, and from then on goes its own way. */
export function adoptPaneState(paneId: string, thread: string | null) {
  const slot = slotOf(paneId, thread);
  if (openBySlot.peek()[slot] === undefined) {
    putSlot(slot, thread !== null && isChatShown(thread)); // a new chat starts with the pane closed
  }
}

function putSlot(slot: string, open: boolean) {
  openBySlot.value = { ...openBySlot.peek(), [slot]: open };
  windowStore.set(SLOTS_KEY, JSON.stringify(openBySlot.peek()));
}

const WIDTHS_KEY = 'pengy.rightPaneWidths';

/** The right pane's width in each split pane, kept for this window across a reload. */
const rightPaneWidths = signal<Record<string, number>>(windowStore.json(WIDTHS_KEY, {}));

/** A split pane's right pane width: its own, or the one last chosen in any pane. */
export const rightPaneWidthOf = (paneId: string) => rightPaneWidths.value[paneId] ?? paneW.value;

/** Sets a split pane's right pane width. The next pane to open starts at it. */
export function setRightPaneWidth(paneId: string, width: number) {
  rightPaneWidths.value = { ...rightPaneWidths.peek(), [paneId]: width };
  windowStore.set(WIDTHS_KEY, JSON.stringify(rightPaneWidths.peek()));
  paneW.value = width;
}

// A closed split pane has nothing left to remember. Not before the panes are back after a reload: until then none are listed.
effect(() => {
  const open = new Set(openPanes.value.map((pane) => pane.paneId));
  if (!open.size) {
    return;
  }

  const isKept = (slot: string) => slot.startsWith(' ') || open.has(slot.slice(0, slot.indexOf(' ')));
  const slots = openBySlot.peek();
  if (Object.keys(slots).some((slot) => !isKept(slot))) {
    openBySlot.value = Object.fromEntries(Object.entries(slots).filter(([slot]) => isKept(slot)));
    windowStore.set(SLOTS_KEY, JSON.stringify(openBySlot.peek()));
  }

  const widths = rightPaneWidths.peek();
  if (Object.keys(widths).some((paneId) => !open.has(paneId))) {
    rightPaneWidths.value = Object.fromEntries(Object.entries(widths).filter(([paneId]) => open.has(paneId)));
    windowStore.set(WIDTHS_KEY, JSON.stringify(rightPaneWidths.peek()));
  }
});

/** One split pane's part of a store keyed by pane and chat, keyed by chat alone. */
function slotsOfPane<Value>(slots: Record<string, Value>, paneId: string) {
  const prefix = `${paneId} `;

  return Object.fromEntries(Object.entries(slots).flatMap(([slot, value]) => (slot.startsWith(prefix) ? [[slot.slice(prefix.length), value]] : [])));
}

/** The same, given to another split pane: only the values that pass `isValue`. */
function slotsForPane<Value>(saved: unknown, paneId: string, isValue: (value: unknown) => value is Value): Record<string, Value> {
  if (!saved || typeof saved !== 'object') {
    return {};
  }

  return Object.fromEntries(Object.entries(saved).flatMap(([key, value]) => (isValue(value) ? [[`${paneId} ${key}`, value]] : [])));
}

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

keepPerPane('rightPane', {
  read: (paneId) => ({
    open: slotsOfPane(openBySlot.peek(), paneId),
    fullWidth: slotsOfPane(fullWidthBySlot.peek(), paneId),
    width: rightPaneWidths.peek()[paneId]
  }),
  write: (paneId, saved) => {
    const { open, fullWidth, width } = (saved ?? {}) as Record<string, unknown>;
    openBySlot.value = { ...openBySlot.peek(), ...slotsForPane(open, paneId, isBoolean) };
    windowStore.set(SLOTS_KEY, JSON.stringify(openBySlot.peek()));
    fullWidthBySlot.value = { ...fullWidthBySlot.peek(), ...slotsForPane(fullWidth, paneId, isBoolean) };
    if (typeof width === 'number' && Number.isFinite(width)) {
      rightPaneWidths.value = { ...rightPaneWidths.peek(), [paneId]: width };
      windowStore.set(WIDTHS_KEY, JSON.stringify(rightPaneWidths.peek()));
    }
  }
});

/** The chat in the focused split pane: the sidebar and the window's shortcuts go by its pane. */
const focusedChat = signal<string | null>(null);

export const paneOpen = computed(() => isPaneShown(focusedChat.value, focusedPaneId.value));
export const paneFullWidth = computed(() => isPaneFullWidth(focusedChat.value, focusedPaneId.value));

/** The split pane beside the sidebar: the top-left one, or the focused one before the panes are listed. */
const sidePane = computed(() => {
  const topLeft = openPanes.value.find((pane) => pane.paneId === topLeftPaneId.value);

  return topLeft ?? { paneId: focusedPaneId.value, threadId: focusedChat.value };
});

/** Whether the pane beside the sidebar has its right side open: the sidebar makes room for that one, not for the focused one. */
const sidePaneOpen = computed(() => isPaneShown(sidePane.value.threadId, sidePane.value.paneId));
const sidePaneFullWidth = computed(() => isPaneFullWidth(sidePane.value.threadId, sidePane.value.paneId));

export function focusPane(thread: string | null) {
  if (thread === focusedChat.peek()) {
    return;
  }

  focusedChat.value = thread;

  // Restoring a remembered-open pane beside the sidebar follows the same drawer rule as an explicit open.
  if (focusedPaneId.peek() === sidePane.peek().paneId && sidePaneOpen.peek()) {
    autoCloseSidebar();
  }
}

/** Open or collapse a chat's right pane in one split pane (by default the one `paneFor` picks), and remember it. */
export function setPane(thread: string | null, open: boolean, paneId = paneFor(thread)) {
  const key = thread ?? NEW_CHAT;
  if (thread) {
    try {
      localStorage.setItem(PANE_KEY(thread), open ? '1' : '0');
    } catch {
      /* remembered for this session only */
    }
  }

  openByChat.value = { ...openByChat.peek(), [key]: open };
  putSlot(slotOf(paneId, thread), open);
  if (!open) {
    fullWidthBySlot.value = { ...fullWidthBySlot.peek(), [slotOf(paneId, thread)]: false };
  } else if (paneId === sidePane.peek().paneId && thread === sidePane.peek().threadId) {
    autoCloseSidebar(); // only the pane beside the sidebar competes with it for room
  }
}

// A new chat starts with the right pane closed. Going back to a pane that already has one is not starting it.
effect(() => {
  const started = newChatStarted.value;
  if (started) {
    untracked(() => setPane(null, false, started.paneId));
  }
});

/** Expand the right pane to the split pane's full width (opening it if needed) or restore its split width. */
export function setPaneFullWidth(thread: string | null, full: boolean, paneId = paneFor(thread)) {
  fullWidthBySlot.value = { ...fullWidthBySlot.peek(), [slotOf(paneId, thread)]: full };
  if (full) {
    setPane(thread, true, paneId);
  }
}

/**
 * Open or collapse the sidebar. On a viewport too narrow for both, opening it closes the right pane. A full-width right pane
 * stays full width: it needs no room for the chat beside it.
 */
export function setSidebarOpen(open: boolean) {
  sidebarOpen.value = open;
  const { paneId, threadId } = sidePane.peek();
  if (open && sidePaneOpen.peek() && !sidePaneFullWidth.peek() && !bothFit()) {
    // Only for now: the chat keeps what it remembers.
    putSlot(slotOf(paneId, threadId), false);
  }
}

/** Opening the pane on a narrow viewport closes the sidebar first, so the chat keeps its room. */
function autoCloseSidebar() {
  if (sidebarOpen.value && !bothFit()) {
    sidebarOpen.value = false;
  }
}
