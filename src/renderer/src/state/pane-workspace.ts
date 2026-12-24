import { signal } from '@preact/signals';
import type { DockviewApi, IDockviewPanel, SerializedDockview } from 'dockview-react';
import { windowStore } from '@/lib/store';

export interface OpenPaneSummary {
  paneId: string;
  threadId: string | null;
}

export interface BootOptions {
  initialThreadId: string | null;
  hasInitialThread: boolean;
  sidebarOpen: boolean;
  /** What the pane this window was torn out of had, for its first pane. */
  paneState: unknown;
}

// A preloaded 1x1 transparent PNG data URI: Chromium on macOS ignores unattached or empty canvases in setDragImage().
const TRANSPARENT_PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
let blankDragImage: HTMLImageElement | null = null;

function ensureBlankDragImage(): HTMLImageElement {
  if (!blankDragImage) {
    blankDragImage = new Image();
    blankDragImage.src = TRANSPARENT_PIXEL;
  }

  return blankDragImage;
}

if (typeof Image !== 'undefined') {
  ensureBlankDragImage();
}

/** Hides the browser's default DOM snapshot so only the single adaptive floating pill follows the cursor. */
export function suppressNativeDragImage(dataTransfer: DataTransfer) {
  dataTransfer.setDragImage(ensureBlankDragImage(), 0, 0);
}

function parsePaneState(raw: string | null): unknown {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** Parsed once from window.location.search for torn-out full-shell windows. */
export function getBootOptions(): BootOptions {
  const params = new URLSearchParams(globalThis.location?.search ?? '');
  const hasInitialThread = params.has('threadId');
  const rawThreadId = params.get('threadId');
  const initialThreadId = rawThreadId && rawThreadId.length > 0 ? rawThreadId : null;
  const sidebarOpen = params.get('sidebar') !== '0';

  return { initialThreadId, hasInitialThread, sidebarOpen, paneState: parsePaneState(params.get('paneState')) };
}

/**
 * A store that keeps something for each split pane: what it has for one pane, and how to give that to another. A pane that moves,
 * by dragging it within the window, to another window or out into a new one, is a new pane and takes the old one's state this way.
 * What is read must survive JSON, to reach another window.
 */
export interface PaneKeeper {
  read: (paneId: string) => unknown;
  write: (paneId: string, saved: unknown) => void;
}

const paneKeepers = new Map<string, PaneKeeper>();

export const keepPerPane = (name: string, keeper: PaneKeeper) => void paneKeepers.set(name, keeper);

/** Everything the stores keep for a split pane. */
export const readPaneState = (paneId: string): Record<string, unknown> =>
  Object.fromEntries([...paneKeepers].map(([name, keeper]) => [name, keeper.read(paneId)]));

/** Gives a split pane what another had, as `readPaneState` read it, possibly in another window. */
export function writePaneState(paneId: string, saved: unknown) {
  if (!saved || typeof saved !== 'object') {
    return;
  }

  for (const [name, keeper] of paneKeepers) {
    const value = (saved as Record<string, unknown>)[name];
    if (value !== undefined) {
      keeper.write(paneId, value);
    }
  }
}

/** One pane's part of a store keyed `<paneId> <rest>`, keyed by the rest alone, each value passed through `copyOf`. */
export function keyedOfPane<Value, Copy>(keyed: Record<string, Value>, paneId: string, copyOf: (value: Value) => Copy): Record<string, Copy> {
  const prefix = `${paneId} `;

  return Object.fromEntries(Object.entries(keyed).flatMap(([key, value]) => (key.startsWith(prefix) ? [[key.slice(prefix.length), copyOf(value)]] : [])));
}

/** The same, given to another pane: only the values `check` returns, keyed for that pane. */
export function keyedForPane<Value>(saved: unknown, paneId: string, check: (value: unknown) => Value | null): Record<string, Value> {
  if (!saved || typeof saved !== 'object') {
    return {};
  }

  return Object.fromEntries(
    Object.entries(saved).flatMap(([key, value]) => {
      const checked = check(value);

      return checked === null ? [] : [[`${paneId} ${key}`, checked]];
    })
  );
}

const LAYOUT_KEY = 'pengy.panes';
let nextPaneNumber = 1;

export function createPaneId(): string {
  return `pane-${Date.now().toString(36)}-${nextPaneNumber++}`;
}

export const dockviewApi = signal<DockviewApi | null>(null);
export const openPanes = signal<OpenPaneSummary[]>([]);
export const focusedPaneId = signal<string | null>(null);
export const topLeftPaneId = signal<string | null>(null);
/** Set each time a split pane starts a new chat, for what a new chat starts without (the right pane). */
export const newChatStarted = signal<{ paneId: string | null } | null>(null);
export const currentWindowId = signal<number>(0);
export const isThreadDragging = signal<boolean>(false);

/** Re-syncs reactive pane summaries from Dockview's live panel list. */
export function syncOpenPanes(api: DockviewApi | null) {
  if (!api) {
    openPanes.value = [];
    focusedPaneId.value = null;

    return;
  }

  openPanes.value = api.panels.map((panel) => ({
    paneId: panel.id,
    threadId: (panel.params as { threadId?: string | null } | undefined)?.threadId ?? null
  }));
  focusedPaneId.value = api.activePanel?.id ?? null;
  windowStore.set(LAYOUT_KEY, JSON.stringify(api.toJSON()));
}

/** Puts back the split panes a reload of the page took down. False when there were none. */
export function restorePanes(api: DockviewApi): boolean {
  const saved = windowStore.json<SerializedDockview | null>(LAYOUT_KEY, null);
  if (!saved) {
    return false;
  }

  try {
    api.fromJSON(saved);
  } catch (e) {
    console.error('Could not restore the split panes', e);
    api.clear();
  }

  arePanesRestored = api.panels.length > 0;

  return arePanesRestored;
}

/** Whether this page started with the split panes of before a reload. */
export let arePanesRestored = false;

/** Returns how many panes in this window currently display a given thread. */
export function openCountForThread(threadId: string): number {
  let count = 0;
  for (const pane of openPanes.value) {
    if (pane.threadId === threadId) {
      count++;
    }
  }

  return count;
}

/**
 * The split pane something about a chat goes to when nothing says which: the focused pane if it shows the chat, else the first
 * that does. Null when no pane shows it. What the agent opens goes there, and so does a chat's browser page, which can only be in
 * one place.
 */
export function paneFor(threadId: string | null): string | null {
  const showing = openPanes.value.filter((pane) => pane.threadId === threadId);

  return (showing.find((pane) => pane.paneId === focusedPaneId.value) ?? showing[0])?.paneId ?? null;
}

/** True when a thread is currently displayed inside the focused pane. */
export function isThreadInFocusedPane(threadId: string): boolean {
  const focused = focusedPaneId.value;
  if (!focused) {
    return false;
  }

  return openPanes.value.some((pane) => pane.paneId === focused && pane.threadId === threadId);
}

/** Updates the thread shown inside a specific Dockview panel. */
export function setPanelThread(panel: IDockviewPanel | undefined, threadId: string | null) {
  if (!panel) {
    return;
  }

  const current = (panel.params as { threadId?: string | null } | undefined)?.threadId ?? null;
  if (current === threadId) {
    return;
  }

  panel.api.updateParameters({ threadId });
  syncOpenPanes(dockviewApi.value);
}

/** As `setPanelThread`, for a pane known by its ID. A pane closed since is left alone. */
export function setPaneThread(paneId: string | null, threadId: string | null) {
  setPanelThread(paneId ? dockviewApi.value?.getPanel(paneId) : undefined, threadId);
}

/** Replaces the focused pane's thread without opening a new split. */
export function setFocusedPaneThread(threadId: string | null) {
  const api = dockviewApi.value;
  if (!api) {
    return;
  }

  const panel = api.activePanel ?? api.panels[0];
  if (panel && !panel.api.isActive) {
    panel.api.setActive();
  }

  setPanelThread(panel, threadId);
}

/** Splits relative to the reference (or focused) pane and opens the thread in the new pane. */
export function splitPaneWithThread(
  threadId: string | null,
  direction: 'left' | 'right' | 'above' | 'below' = 'right',
  referencePaneId?: string
): string | null {
  const api = dockviewApi.value;
  if (!api) {
    return null;
  }

  const referencePanel = referencePaneId ? api.getPanel(referencePaneId) : (api.activePanel ?? api.panels[0]);
  const id = createPaneId();
  const panel = api.addPanel({
    id,
    component: 'conversation',
    params: { threadId },
    position: referencePanel?.group ? { referenceGroup: referencePanel.group, direction } : undefined
  });
  panel.api.setActive();
  syncOpenPanes(api);

  return id;
}

/** Closes a pane by ID. Returns true if closed, false if it was the last remaining pane. */
export function closePaneById(paneId: string): boolean {
  const api = dockviewApi.value;
  if (!api || api.panels.length <= 1) {
    return false;
  }

  const panel = api.getPanel(paneId);
  if (!panel) {
    return false;
  }

  panel.api.close();
  syncOpenPanes(api);

  return true;
}

/** Closes every unfocused pane that shows a chat which is gone. The focused one is for the caller to give another chat. */
export function closePanesOf(threadId: string) {
  for (const pane of openPanes.value) {
    if (pane.threadId === threadId && pane.paneId !== focusedPaneId.value) {
      closePaneById(pane.paneId);
    }
  }
}

/** Closes the currently focused pane. Returns false when only one pane remains. */
export function closeFocusedPane(): boolean {
  const api = dockviewApi.value;
  if (!api || !api.activePanel || api.panels.length <= 1) {
    return false;
  }

  return closePaneById(api.activePanel.id);
}

/** Moves focus to the nearest pane in a spatial direction (for Option+Cmd+Arrow shortcuts). */
export function focusAdjacentPane(direction: 'left' | 'right' | 'up' | 'down'): boolean {
  const api = dockviewApi.value;
  const active = api?.activePanel;
  if (!api || !active || api.panels.length <= 1) {
    return false;
  }

  const activeEl = active.group?.element;
  if (!activeEl) {
    return false;
  }

  const origin = activeEl.getBoundingClientRect();
  const originX = origin.left + origin.width / 2;
  const originY = origin.top + origin.height / 2;

  let bestPanel: IDockviewPanel | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const candidate of api.panels) {
    if (candidate.id === active.id || !candidate.group?.element) {
      continue;
    }

    const rect = candidate.group.element.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = cx - originX;
    const dy = cy - originY;

    const isMatch =
      (direction === 'left' && dx < -10) || (direction === 'right' && dx > 10) || (direction === 'up' && dy < -10) || (direction === 'down' && dy > 10);

    if (!isMatch) {
      continue;
    }

    const primary = direction === 'left' || direction === 'right' ? Math.abs(dx) : Math.abs(dy);
    const secondary = direction === 'left' || direction === 'right' ? Math.abs(dy) : Math.abs(dx);
    const score = primary + secondary * 2;
    if (score < bestScore) {
      bestScore = score;
      bestPanel = candidate;
    }
  }

  if (bestPanel) {
    bestPanel.api.setActive();
    syncOpenPanes(api);

    return true;
  }

  return false;
}
