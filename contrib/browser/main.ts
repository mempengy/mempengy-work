import { implement, thumbnail as makeThumbnail, type MainFeature } from '../../src/feature-api/main';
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
  devChecks: {
    browser: () => import('./dev/spike').then((spike) => spike.runBrowserSpike()),
    'browser-tabs': () => import('./dev/tabs-spike').then((spike) => spike.runBrowserTabsSpike())
  },
  devBench: async (window) => {
    const { BrowserManager: Manager } = await import('./server/manager');
    const bench = new Manager(
      window,
      (event) => event.type !== 'state' && console.log('E2E> browser event', event.type, event.id, ('byAgent' in event ? event.byAgent : undefined) ?? '')
    );

    return {
      tools: () => browserTools(() => bench),
      report: (threadId) => bench.list(threadId).map((tab) => `tab ${tab.id} ${JSON.stringify(tab.title)} ${tab.url}`),
      destroy: () => bench.destroy()
    };
  },
  setup(context) {
    let manager: BrowserManager | undefined;
    /** The manager loads with the first window, not with the app's start. */
    let loading: Promise<void> | undefined;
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
          loading ??= import('./server/manager').then((managerModule) => {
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
      tools: () => browserTools(() => manager, makeThumbnail),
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
