import { signal } from '@preact/signals-react';
import {
  notice,
  setPane,
  scopeIdForOwner,
  activateTab,
  closeTabEverywhere,
  layoutOf,
  openTab,
  patchTab,
  ipcErrorMessage,
  renderSurface
} from '@mempengy/feature-api/renderer';
import type { BrowserEvent, BrowserFrameEvent, BrowserTabInfo } from '@mempengy/shared/features/browser/common/types';
import { browserApi } from './api';

import { copy as browserCopy } from '@mempengy/shared/features/browser/copy';

/** The kind of the browser's tab. */
export const BROWSER_TAB = 'contrib:browser' as const;

/** Live state (address, title, loading, history) of each browser tab, pushed from main. */
export const browserInfo = signal<Record<string, BrowserTabInfo>>({});
/** A frozen page image shown while HTML menus temporarily cover the native browser view. */
export const browserPreviews = signal<Record<string, string>>({});
/** Latest livestreamed CDP screencast frame per tab (headless / web server mode). */
export const browserFrames = signal<Record<string, BrowserFrameEvent>>({});

export function onBrowserFrame(frame: BrowserFrameEvent) {
  browserFrames.value = { ...browserFrames.value, [frame.tabId]: frame };
}

export function showBrowserPreview(id: string, image: string) {
  browserPreviews.value = { ...browserPreviews.value, [id]: image };
}

export function clearBrowserPreview(id: string) {
  const { [id]: _gone, ...rest } = browserPreviews.value;
  browserPreviews.value = rest;
}

/** The tab each chat's agent is working in. */
export const workingTabs = signal<Record<string, string>>({});

/** Marks a tab as the one its chat's agent works in, or no longer. */
function setWorking({ threadId, id }: { threadId: string; id: string }, isWorking: boolean) {
  const { [threadId]: current, ...rest } = workingTabs.value;
  if (isWorking) {
    workingTabs.value = { ...rest, [threadId]: id };
  } else if (current === id) {
    workingTabs.value = rest;
  }
}

/** Focus a tab and open the pane. */
export function showBrowserTab(threadId: string, id: string) {
  const tab = browserInfo.value[id];
  openTab(threadId, { kind: BROWSER_TAB, id, url: tab?.url || undefined, title: tab?.title || undefined });
  activateTab(threadId, `${BROWSER_TAB}:${id}`);
  setPane(threadId, true);
}

/** A browser tab's label: its title, else its site, else "New tab". */
export function browserLabel(tab: { url?: string; title?: string }) {
  if (tab.title) {
    return tab.title;
  }

  try {
    return tab.url ? new URL(tab.url).host : browserCopy.newTab;
  } catch {
    return browserCopy.newTab;
  }
}

export function onBrowserEvent(e: BrowserEvent) {
  if (e.type === 'closed') {
    const { [e.id]: _gone, ...rest } = browserInfo.value;
    browserInfo.value = rest;
    const { [e.id]: _goneFrame, ...restFrames } = browserFrames.value;
    browserFrames.value = restFrames;
    closeTabEverywhere(e.threadId, `${BROWSER_TAB}:${e.id}`);

    return;
  }

  browserInfo.value = { ...browserInfo.value, [e.id]: e };
  if (e.type === 'working' || e.type === 'idle') {
    return setWorking(e, e.type === 'working');
  }

  const isOpen = layoutOf(e.threadId).open.some((entry) => entry.kind === BROWSER_TAB && entry.id === e.id);
  const tab = { kind: BROWSER_TAB, id: e.id, url: e.url || undefined, title: e.title || undefined };
  if (e.type === 'opened' && e.byAgent && !isOpen) {
    // The agent works in the background: the tab joins the strip but does not take focus or open the pane.
    openTab(e.threadId, tab, false);
  }

  if (e.type === 'show') {
    // An explicit request to show the user something: focus the tab and open the pane.
    openTab(e.threadId, tab);
    activateTab(e.threadId, `${BROWSER_TAB}:${e.id}`);
    setPane(e.threadId, true);
  }

  if (e.type === 'hide' && layoutOf(e.threadId).active === `${BROWSER_TAB}:${e.id}`) {
    setPane(e.threadId, false);
  }

  patchTab(e.threadId, `${BROWSER_TAB}:${e.id}`, { url: e.url || undefined, title: e.title || undefined });
}

/** Close a browser tab and free its page. Its address stays in the layout so it can be reopened. */
export function closeBrowserView(id: string) {
  void browserApi.close(id);
  const threadId = browserInfo.value[id]?.threadId;
  if (threadId) {
    setWorking({ threadId, id }, false);
  }

  const { [id]: _gone, ...rest } = browserInfo.value;
  browserInfo.value = rest;
}

export async function navigateTab(id: string, url: string) {
  try {
    await browserApi.navigate(id, url);
  } catch (e) {
    notice.value = ipcErrorMessage(e);
  }
}

/** A reload in the middle of a run finds out which tabs agents are working in. */
export function loadWorkingTabs() {
  if (window.pengy) {
    void browserApi.working().then((tabs) => tabs.forEach((tab) => onBrowserEvent({ ...tab, type: 'working' })));
  }
}

const afterPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

/** Puts a still picture of the page under the native view so the menu can hide the view smoothly without a flash or jitter. */
export async function freezeBrowserView(tabId: string) {
  // Only Electron's native WebContentsView sits above HTML popovers; web livestreams are regular DOM elements.
  if (renderSurface() !== 'electron') {
    return;
  }

  try {
    const still = await browserApi.still(tabId);
    const png = still ? '' : await browserApi.screenshot(tabId);
    const src = still || (png ? `data:image/png;base64,${png}` : '');
    if (src) {
      const preview = new Image();
      preview.src = src;
      await preview.decode();
      showBrowserPreview(tabId, src);
      await afterPaint();
    }
  } catch {
    // No website open or capture unavailable: menu still hides the native view via menusOverNativeView.
  }
}

/** A new tab's id: one per tab, so a chat can have several pages. */
export const newBrowserTabId = (threadId: string) => scopeIdForOwner(threadId, `b_${Math.random().toString(16).slice(2, 8)}`);
