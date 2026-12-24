import { computed, effect, signal } from '@preact/signals';

const load = (key: string, fallback: number) => {
  const value = Number(localStorage.getItem(key));

  return value > 0 ? value : fallback;
};

export const SIDEBAR = { min: 200, max: 420, def: 256 };
export const PANE = { min: 320, max: 1400, def: 640 };
export const CHAT_MIN = 400;
/** Left inset clearing the macOS traffic lights in the hiddenInset titlebar. */
export const TRAFFIC_LIGHT_W = 84;
/** Chat header left padding when the sidebar is collapsed, clearing traffic lights + anchored window nav cluster. */
export const HEADER_COLLAPSED_PL = 184;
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
/** True while a pane divider is being dragged: transitions off, native browser view hidden. */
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
    ? Math.max(SIDEBAR.min, Math.min(SIDEBAR.max, vw.value - DRAWER_GAP))
    : Math.max(SIDEBAR.min, Math.min(SIDEBAR.max, vw.value - CHAT_MIN - (paneOpen.value ? PANE.min : 0)));
/** Effective sidebar width while drawn: the user's width, clamped to what the viewport allows. */
export const effSidebarW = () => Math.min(sidebarW.value, sidebarMaxW());
/** Widest the right pane may be: leaves room for the sidebar (if open) and the chat minimum. */
export const paneMaxW = () =>
  overlayMode()
    ? Math.min(PANE.max, vw.value - DRAWER_GAP)
    : Math.max(PANE.min, Math.min(PANE.max, vw.value - (sidebarOpen.value ? effSidebarW() : 0) - CHAT_MIN));

/** Can sidebar + chat minimum + pane minimum all fit in the viewport right now? */
const bothFit = () => effSidebarW() + CHAT_MIN + PANE.min <= vw.value;

export const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));

/** Count of open HTML overlays (dialogs, menus). The native browser view paints above HTML, so it hides while this is > 0. */
export const overlays = signal(0);

const PANE_KEY = (thread: string) => `pengy.pane.${thread}`;
/** A chat not yet started has nothing to remember, but its pane still toggles. */
const NEW_CHAT = '__draft__';

/** What has been opened or closed since start-up, by chat. A chat not listed is as it was left. */
const openByChat = signal<Record<string, boolean>>({});
/** Right pane expanded to fill the app window width (not OS fullscreen). Session-only so reloads never hide the chat. */
const fullWidthByChat = signal<Record<string, boolean>>({});

const isRememberedOpen = (thread: string) => {
  try {
    return localStorage.getItem(PANE_KEY(thread)) === '1';
  } catch {
    return false; // storage unavailable: stay collapsed
  }
};

/**
 * Right pane: collapsed by default; after that, whatever the user (or the agent showing something) last left it as, per chat.
 * Every split pane showing the chat draws from this, so whoever opens it does not need to know where the chat is on screen.
 */
export const isPaneShown = (thread: string | null) => openByChat.value[thread ?? NEW_CHAT] ?? (!!thread && isRememberedOpen(thread));

export const isPaneFullWidth = (thread: string | null) => isPaneShown(thread) && !!fullWidthByChat.value[thread ?? NEW_CHAT];

/** The chat in the focused split pane: the sidebar and the window's shortcuts go by its pane. */
const focusedChat = signal<string | null>(null);

export const paneOpen = computed(() => isPaneShown(focusedChat.value));
export const paneFullWidth = computed(() => isPaneFullWidth(focusedChat.value));

export function focusPane(thread: string | null) {
  if (thread === focusedChat.peek()) {
    return;
  }

  focusedChat.value = thread;
  if (!thread) {
    setPane(null, false); // a new chat starts with the pane closed
  }

  // Restoring a remembered-open pane follows the same drawer rule as an explicit open.
  if (paneOpen.peek()) {
    autoCloseSidebar();
  }
}

/** Open or collapse a chat's pane and remember it. */
export function setPane(thread: string | null, open: boolean) {
  const key = thread ?? NEW_CHAT;
  if (thread) {
    try {
      localStorage.setItem(PANE_KEY(thread), open ? '1' : '0');
    } catch {
      /* remembered for this session only */
    }
  }

  openByChat.value = { ...openByChat.peek(), [key]: open };
  if (!open) {
    fullWidthByChat.value = { ...fullWidthByChat.peek(), [key]: false };
  } else if (thread === focusedChat.peek()) {
    autoCloseSidebar();
  }
}

/** Expand the right pane to full window width (opening it if needed) or restore its split width. */
export function setPaneFullWidth(thread: string | null, full: boolean) {
  fullWidthByChat.value = { ...fullWidthByChat.peek(), [thread ?? NEW_CHAT]: full };
  if (full) {
    setPane(thread, true);
  }
}

/** Open or collapse the sidebar. On a viewport too narrow for both, opening it closes the right pane. */
export function setSidebarOpen(open: boolean) {
  sidebarOpen.value = open;
  if (open && paneFullWidth.value) {
    setPaneFullWidth(focusedChat.peek(), false);
  }

  if (open && paneOpen.value && !bothFit()) {
    // Only for now: the chat keeps what it remembers.
    openByChat.value = { ...openByChat.peek(), [focusedChat.peek() ?? NEW_CHAT]: false };
  }
}

/** Opening the pane on a narrow viewport closes the sidebar first, so the chat keeps its room. */
function autoCloseSidebar() {
  if (sidebarOpen.value && !bothFit()) {
    sidebarOpen.value = false;
  }
}
