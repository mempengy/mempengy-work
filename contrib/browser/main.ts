import { implement, type MainFeature } from '../../src/main/contrib-host/types';
import { BROWSING_NOTE } from './common/guide';
import type { BrowserManager } from './server/manager';
import { browserTools } from './server/tools';
import { browser, browserContract } from './shared';

/**
 * The in-app browser as a feature: one manager owns every tab as a native view in the windows, the agent's tools drive them, and the
 * window's tab asks the manager through the contract. The manager is made with the first window and ends with the last.
 */
export const browserMain: MainFeature = {
  manifest: browser,
  setup(context) {
    let manager: BrowserManager | undefined;
    /** The manager and the code that draws a page's thumbnail load with the first window, not with the app's start. */
    let loading: Promise<void> | undefined;
    let thumbnail: ((base64: string) => string | undefined) | undefined;
    const { localAccess } = context.core!;
    const managerOrThrow = async () => {
      await loading;
      if (!manager) {
        throw new Error('Browser is not available');
      }

      return manager;
    };

    return {
      windows: {
        created(win) {
          loading ??= Promise.all([import('./server/manager'), import('../../src/main/thumbnail')]).then(([managerModule, thumbnailModule]) => {
            thumbnail = thumbnailModule.thumbnail;
            manager = new managerModule.BrowserManager(win, (event) => void context.push(browserContract, 'event', event), { access: localAccess });
          });
        },
        navigated: (win) => manager?.hideIn(win),
        closing: (win, next) => manager?.leaveWindow(win, next),
        allClosed() {
          void loading?.then(() => {
            manager?.destroy();
            manager = undefined;
            loading = undefined;
          });
        }
      },
      tools: () =>
        browserTools(
          () => manager,
          (base64) => thumbnail?.(base64)
        ),
      agentExtension: {
        promptNote: (toolNames) => (toolNames.has('browser_navigate') ? `\n\n${BROWSING_NOTE}` : '')
      },
      hooks: { onTurnEnd: (threadId) => manager?.endTurn(threadId) },
      onThreadDeleted: (threadId) => manager?.closeThread(threadId),
      workingTabFrame: (tabId) => manager?.workingFrame(tabId),
      ipc: implement(browserContract, {
        open: async (threadId, tabId, url) => (await managerOrThrow()).open(threadId, tabId, url),
        close: (tabId) => manager?.close(tabId),
        bounds: (tabId, rect) => manager?.setBounds(tabId, rect, context.senderWindow()),
        screenshot: (tabId) => manager?.service(tabId)?.screenshot() ?? '',
        still: (tabId, size) => manager?.service(tabId)?.still(size) ?? '',
        navigate: async (tabId, url) => {
          const service = manager?.service(tabId);
          await service?.navigate(url);

          return service?.wc.getURL();
        },
        working: () => manager?.workingTabs() ?? [],
        control: (tabId, on) => manager?.control(tabId, on),
        nav: (tabId, action) => manager?.service(tabId)?.nav(action)
      })
    };
  }
};
