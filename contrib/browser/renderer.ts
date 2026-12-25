import type { RendererFeature } from '../../src/renderer/src/contrib-host/types';
import { copy } from '../../src/themes/active';
import { browser } from './shared';

/** The address's host, for a tool's words. Defined here rather than taken from the chat's, which loads the features. */
const hostOf = (url: string) => {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`).host;
  } catch {
    return url;
  }
};

export const browserRenderer: RendererFeature = {
  manifest: browser,
  toolWords: {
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
  },
  /** Stands in for the main process in a plain browser tab. */
  preview: {
    open: (threadId: string, tabId: string, url?: string) => ({
      id: tabId,
      threadId,
      url: url ?? '',
      title: '',
      loading: false,
      canBack: false,
      canForward: false,
      busy: false,
      controlled: false
    }),
    control: () => undefined,
    working: () => [],
    close: () => undefined,
    bounds: () => undefined,
    nav: () => undefined,
    still: () => '',
    screenshot: () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 1200, height: 900 });
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#222';
      context.font = 'bold 48px sans-serif';
      context.fillText('Simple, transparent pricing', 280, 140);

      return canvas.toDataURL('image/png').split(',')[1];
    },
    navigate: (_tabId: string, url: string) => url
  }
};
