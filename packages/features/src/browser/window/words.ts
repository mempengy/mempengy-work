import type { ToolWords } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/features/browser/copy';

/** The address's host, for a tool's words. Defined here rather than taken from the chat's, which loads the features. */
const hostOf = (url: string) => {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`).host;
  } catch {
    return url;
  }
};

/** How the chat words each of the browser's tools. */
export const browserToolWords: Record<string, ToolWords> = {
  browser_navigate: [copy.browser_navigate.done, copy.browser_navigate.doing, (arg) => hostOf(arg('url'))],
  browser_snapshot: [copy.browser_snapshot.done, copy.browser_snapshot.doing],
  browser_click: [copy.browser_click.done, copy.browser_click.doing],
  browser_type: [copy.browser_type.done, copy.browser_type.doing],
  browser_screenshot: [copy.browser_screenshot.done, copy.browser_screenshot.doing],
  browser_key: [copy.browser_key.done, copy.browser_key.doing],
  browser_select: [copy.browser_select.done, copy.browser_select.doing],
  browser_scroll: [copy.browser_scroll.done, copy.browser_scroll.doing],
  browser_back: [copy.browser_back.done, copy.browser_back.doing],
  browser_wait: [copy.browser_wait.done, copy.browser_wait.doing],
  browser_do: [copy.browser_do.done, copy.browser_do.doing],
  browser_extract_text: [copy.browser_extract_text.done, copy.browser_extract_text.doing],
  browser_open_tab: [copy.browser_open_tab.done, copy.browser_open_tab.doing],
  browser_list_tabs: [copy.browser_list_tabs.done, copy.browser_list_tabs.doing],
  browser_close_tab: [copy.browser_close_tab.done, copy.browser_close_tab.doing],
  browser_show: [copy.browser_show.done, copy.browser_show.doing],
  browser_hide: [copy.browser_hide.done, copy.browser_hide.doing]
};

/** What a browser call is doing, in words ("Opening example.com"). */
export function browserCallWords(name: string, args: Record<string, unknown>, isRunning: boolean): string {
  const words = browserToolWords[name];
  if (!words) {
    return '';
  }

  const detail = words[2]?.((key) => (typeof args[key] === 'string' ? (args[key] as string) : '')) ?? '';
  const text = words[isRunning ? 1 : 0];

  return detail ? text.replace('{x}', detail) : text.replace(/ ?“?\{x\}”?/, '');
}
