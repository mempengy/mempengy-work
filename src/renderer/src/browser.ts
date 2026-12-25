import { signal } from '@preact/signals';
import { notice } from './state';
import { setPane } from './layout';
import { activateTab, closeTabEverywhere, layoutOf, openTab, patchBrowser } from './tabs';
import type { BrowserEvent, BrowserTabInfo } from '../../shared/ipc';
import { browserApi } from './browser-api';
import { ipcErrorMessage } from '@/lib/errors';
import { copy } from '../../themes/active';

/** Live state (address, title, loading, history) of each browser tab, pushed from main. */
export const browserInfo = signal<Record<string, BrowserTabInfo>>({});
/** A frozen page image shown while HTML menus temporarily cover the native browser view. */
export const browserPreviews = signal<Record<string, string>>({});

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
  openTab(threadId, { kind: 'browser', id, url: tab?.url || undefined, title: tab?.title || undefined });
  activateTab(threadId, `browser:${id}`);
  setPane(threadId, true);
}

/** A browser tab's label: its title, else its site, else "New tab". */
export function browserLabel(tab: { url?: string; title?: string }) {
  if (tab.title) {
    return tab.title;
  }

  try {
    return tab.url ? new URL(tab.url).host : copy.browser.newTab;
  } catch {
    return copy.browser.newTab;
  }
}

export function onBrowserEvent(e: BrowserEvent) {
  if (e.type === 'closed') {
    const { [e.id]: _gone, ...rest } = browserInfo.value;
    browserInfo.value = rest;
    closeTabEverywhere(e.threadId, `browser:${e.id}`);

    return;
  }

  browserInfo.value = { ...browserInfo.value, [e.id]: e };
  if (e.type === 'working' || e.type === 'idle') {
    return setWorking(e, e.type === 'working');
  }

  const isOpen = layoutOf(e.threadId).open.some((entry) => entry.kind === 'browser' && entry.id === e.id);
  const tab = { kind: 'browser' as const, id: e.id, url: e.url || undefined, title: e.title || undefined };
  if (e.type === 'opened' && e.byAgent && !isOpen) {
    // The agent works in the background: the tab joins the strip but does not take focus or open the pane.
    openTab(e.threadId, tab, false);
  }

  if (e.type === 'show') {
    // An explicit request to show the user something: focus the tab and open the pane.
    openTab(e.threadId, tab);
    activateTab(e.threadId, `browser:${e.id}`);
    setPane(e.threadId, true);
  }

  if (e.type === 'hide' && layoutOf(e.threadId).active === `browser:${e.id}`) {
    setPane(e.threadId, false);
  }

  patchBrowser(e.threadId, e.id, { url: e.url || undefined, title: e.title || undefined });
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
