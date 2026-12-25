import type { ToolWords } from '../../../src/renderer/src/contrib-host/types';
import { copy } from '../../../src/themes/active';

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
  browser_navigate: [copy.chat.tools.browser_navigate.done, copy.chat.tools.browser_navigate.doing, (arg) => hostOf(arg('url'))],
  browser_snapshot: [copy.chat.tools.browser_snapshot.done, copy.chat.tools.browser_snapshot.doing],
  browser_click: [copy.chat.tools.browser_click.done, copy.chat.tools.browser_click.doing],
  browser_type: [copy.chat.tools.browser_type.done, copy.chat.tools.browser_type.doing],
  browser_screenshot: [copy.chat.tools.browser_screenshot.done, copy.chat.tools.browser_screenshot.doing],
  browser_key: [copy.chat.tools.browser_key.done, copy.chat.tools.browser_key.doing],
  browser_select: [copy.chat.tools.browser_select.done, copy.chat.tools.browser_select.doing],
  browser_scroll: [copy.chat.tools.browser_scroll.done, copy.chat.tools.browser_scroll.doing],
  browser_back: [copy.chat.tools.browser_back.done, copy.chat.tools.browser_back.doing],
  browser_wait: [copy.chat.tools.browser_wait.done, copy.chat.tools.browser_wait.doing],
  browser_do: [copy.chat.tools.browser_do.done, copy.chat.tools.browser_do.doing],
  browser_extract_text: [copy.chat.tools.browser_extract_text.done, copy.chat.tools.browser_extract_text.doing],
  browser_open_tab: [copy.chat.tools.browser_open_tab.done, copy.chat.tools.browser_open_tab.doing],
  browser_list_tabs: [copy.chat.tools.browser_list_tabs.done, copy.chat.tools.browser_list_tabs.doing],
  browser_close_tab: [copy.chat.tools.browser_close_tab.done, copy.chat.tools.browser_close_tab.doing],
  browser_show: [copy.chat.tools.browser_show.done, copy.chat.tools.browser_show.doing],
  browser_hide: [copy.chat.tools.browser_hide.done, copy.chat.tools.browser_hide.doing]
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
