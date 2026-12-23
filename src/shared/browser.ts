/** What each browser tool does, for the policy table. */
export const BROWSER_TOOL_EFFECTS = {
  browser_list_tabs: 'internal',
  browser_show: 'internal',
  browser_hide: 'internal',
  browser_close_tab: 'internal',
  browser_navigate: 'web',
  browser_open_tab: 'web',
  browser_snapshot: 'web',
  browser_extract_text: 'web',
  browser_screenshot: 'web',
  browser_scroll: 'web',
  browser_back: 'web',
  browser_wait: 'web',
  browser_click: 'browser-act',
  browser_type: 'browser-act',
  browser_key: 'browser-act',
  browser_select: 'browser-act',
  browser_do: 'browser-act'
} as const;

/** A browser tool's result starts by naming the tab it came from. */
export const tag = (tabId: string, body: string) => `[tab ${tabId}]\n${body}`;

/** The tab a browser tool's result came from. */
export const tabOf = (output: string | undefined) => output?.match(/^\[tab ([^\]\n]+)\]/)?.[1];
