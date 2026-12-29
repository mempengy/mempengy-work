/** The in-app browser: a real browser the agent drives in tabs the user can watch, take over and keep. */
import { defineContract, type ContribTool, type FeatureManifest } from '../../feature-api/contract';
import type { BrowserEvent, BrowserFrameEvent, BrowserInputEvent, BrowserTabInfo } from './common/types';
import { BROWSER_GUIDE } from './common/guide';

export interface BrowserApi {
  open(threadId: string, tabId: string, url?: string): BrowserTabInfo;
  close(tabId: string): void;
  bounds(tabId: string, rect: { x: number; y: number; width: number; height: number } | null): void;
  screenshot(tabId: string): string;
  /** The page as a data URL, to stand in for the native view during a resize; with `size`, resized out of sight first. */
  still(tabId: string, size?: { width: number; height: number }): string;
  navigate(tabId: string, url: string): string | undefined;
  control(tabId: string, on: boolean): void;
  /** The tabs agents are working in now; changes arrive as the `event` event. */
  working(): BrowserTabInfo[];
  nav(tabId: string, action: 'back' | 'forward' | 'reload' | 'stop'): void;
  /** Forwards user mouse/wheel/keyboard input to a headless livestreamed browser tab. */
  input(tabId: string, event: BrowserInputEvent): void;
}

export interface BrowserEvents {
  /** A tab appeared (the agent may have opened it), changed, was closed by the agent, or is being worked in. */
  event: BrowserEvent;
  /** Live screencast frame pushed by a headless browser tab. */
  frame: BrowserFrameEvent;
}

const scopeTab = <Tab extends BrowserTabInfo>(tab: Tab, scope: (id: string) => string): Tab => ({
  ...tab,
  id: scope(tab.id),
  threadId: scope(tab.threadId)
});

export const browserContract = defineContract<BrowserApi, BrowserEvents>('browser', {
  placement: {
    open: 'container',
    close: 'container',
    bounds: 'container',
    screenshot: 'container',
    still: 'container',
    navigate: 'container',
    control: 'container',
    working: 'container',
    nav: 'container',
    input: 'container'
  },
  scoped: {
    open: [0, 1],
    close: [0],
    bounds: [0],
    screenshot: [0],
    still: [0],
    navigate: [0],
    control: [0],
    nav: [0],
    input: [0]
  },
  chats: { open: [0] },
  results: { open: scopeTab, working: (tabs, scope) => tabs.map((tab) => scopeTab(tab, scope)) },
  events: { event: scopeTab, frame: (frame, scope) => ({ ...frame, tabId: scope(frame.tabId) }) }
});

/** What every browser tool but the one that reads the text returns may hold a view of the page. */
const showingPages = (tools: Record<string, ContribTool>): Record<string, ContribTool> =>
  Object.fromEntries(Object.entries(tools).map(([name, tool]) => [name, name === 'browser_extract_text' ? tool : { ...tool, shows: 'page' as const }]));

export const browser: FeatureManifest = {
  id: 'browser',
  ipc: browserContract,
  environments: ['desktop', 'headless'],
  hostCapabilities: ['nativeBrowser', 'livestreamBrowser'],
  // It keeps one native view for each tab, in the windows, follows the chats' jobs and folders, and reads what the sandbox denies.
  capabilities: ['agent-extension', 'runs', 'core-stores'],
  tools: showingPages({
    browser_list_tabs: { effect: 'internal', limits: { repeat: 'free' } },
    browser_show: { effect: 'internal', limits: { repeat: 'free' } },
    browser_hide: { effect: 'internal', limits: { repeat: 'free' } },
    browser_close_tab: { effect: 'internal', limits: { repeat: 'free' } },
    browser_navigate: { effect: 'web', limits: { repeat: 'free' } },
    browser_open_tab: { effect: 'web', limits: { repeat: 'free' } },
    browser_snapshot: { effect: 'web', limits: { repeat: 'free', rereadable: true } },
    browser_extract_text: { effect: 'web', limits: { repeat: 'free', rereadable: true } },
    browser_screenshot: { effect: 'web', limits: { repeat: 'free' } },
    browser_scroll: { effect: 'web', limits: { repeat: 'free' } },
    browser_back: { effect: 'web', limits: { repeat: 'free' } },
    browser_wait: { effect: 'web', limits: { repeat: 'free' } },
    browser_click: { effect: 'ui-act', limits: { repeat: 'free' } },
    browser_type: { effect: 'ui-act', limits: { repeat: 'free' } },
    browser_key: { effect: 'ui-act', limits: { repeat: 'free' } },
    browser_select: { effect: 'ui-act', limits: { repeat: 'free' } },
    browser_do: { effect: 'ui-act', limits: { repeat: 'free' } }
  }),
  toolGroups: {
    browser: {
      summary: 'a real browser, to look at a running app or a page that needs scripts, sign-in or clicking',
      tools: [
        'browser_list_tabs',
        'browser_navigate',
        'browser_open_tab',
        'browser_snapshot',
        'browser_extract_text',
        'browser_click',
        'browser_type',
        'browser_screenshot',
        'browser_key',
        'browser_select',
        'browser_scroll',
        'browser_back',
        'browser_wait',
        'browser_do',
        'browser_show',
        'browser_hide',
        'browser_close_tab'
      ],
      guide: BROWSER_GUIDE
    }
  }
};
