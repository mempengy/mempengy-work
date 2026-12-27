import { implement, thumbnail as makeThumbnail, type FeatureIpc, type MainFeature } from '@mempengy/feature-api/main';
import { BROWSING_NOTE } from '@mempengy/shared/features/browser/common/guide';
import type { HeadlessBrowserManager } from './server/headless-manager';
import type { BrowserManager } from './server/manager';
import { browserTools } from './server/tools';
import { browser, browserContract } from '@mempengy/shared/features/browser/shared';

/**
 * The in-app browser as a feature: on Desktop, one BrowserManager owns native WebContentsViews;
 * on headless `mempengy-server`, HeadlessBrowserManager drives Chromium over CDP and livestreams frames.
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
  async setup(context) {
    /** A tab is named by an id the window chose, so it is only the caller's to touch when the chat it belongs to is. */
    const onlyOwnTabs = (ipc: FeatureIpc): FeatureIpc => {
      for (const method of ['close', 'bounds', 'screenshot', 'still', 'navigate', 'control', 'nav', 'input']) {
        const handler = ipc.handlers[method];
        ipc.handlers[method] = (...args) => {
          const threadId = manager?.threadOfTab(String(args[0])) ?? headless?.threadOfTab(String(args[0]));
          if (threadId) {
            context.assertChat(threadId);
          }

          return handler(...args);
        };
      }

      return ipc;
    };

    let manager: BrowserManager | undefined;
    let headless: HeadlessBrowserManager | undefined;
    /** The manager loads with the first window (Desktop) or lazily spawns Chrome on first tab (Server). */
    let loading: Promise<void> | undefined;
    const isDesktop = Boolean(process.versions['electron']);
    const { localAccess } = context.core!;

    const ensureHeadless = async (): Promise<HeadlessBrowserManager> => {
      if (!headless) {
        const mod = await import('./server/headless-manager');
        headless = new mod.HeadlessBrowserManager(
          (event) => void context.push(browserContract, 'event', event),
          (frame) => void context.push(browserContract, 'frame', frame),
          { access: localAccess }
        );
      }

      return headless;
    };

    if (!isDesktop) {
      await ensureHeadless();
    }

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
          headless?.destroy();
          headless = undefined;
        }
      },
      tools: () => browserTools(() => (isDesktop ? manager : headless), makeThumbnail),
      agentExtension: {
        promptNote: (toolNames) => (toolNames.has('browser_navigate') ? `\n\n${BROWSING_NOTE}` : '')
      },
      hooks: {
        onTurnEnd: (threadId) => {
          manager?.endTurn(threadId);
          headless?.endTurn(threadId);
        }
      },
      onThreadDeleted: (threadId) => {
        manager?.closeThread(threadId);
        void headless?.closeThread(threadId);
      },
      onQuit: () => {
        headless?.destroy();
        headless = undefined;
      },
      workingTabFrame: (tabId) => manager?.workingFrame(tabId),
      ipc: onlyOwnTabs(
        implement(browserContract, {
          open: async (threadId, tabId, url) =>
            isDesktop ? (await managerOrThrow()).open(threadId, tabId, url) : (await ensureHeadless()).open(threadId, tabId, url),
          close: (tabId) => {
            manager?.close(tabId);
            void headless?.close(tabId);
          },
          bounds: (tabId, rect) => {
            if (isDesktop) {
              manager?.setBounds(tabId, rect, context.senderWindow());
            } else {
              void headless?.setBounds(tabId, rect);
            }
          },
          screenshot: async (tabId) => (isDesktop ? (manager?.service(tabId)?.screenshot() ?? '') : ((await headless?.service(tabId)?.screenshot()) ?? '')),
          still: async (tabId, size) => (isDesktop ? (manager?.service(tabId)?.still(size) ?? '') : ((await headless?.service(tabId)?.still()) ?? '')),
          navigate: async (tabId, url) => {
            if (isDesktop) {
              const service = manager?.service(tabId);
              await service?.navigate(url);

              return service?.wc.getURL();
            }

            const service = (await ensureHeadless()).service(tabId);
            await service?.navigate(url);

            return service?.currentUrl;
          },
          working: () => (isDesktop ? (manager?.workingTabs() ?? []) : (headless?.workingTabs() ?? [])).filter((tab) => context.isOwnChat(tab.threadId)),
          control: (tabId, on) => {
            manager?.control(tabId, on);
            headless?.control(tabId, on);
          },
          nav: (tabId, action) => {
            if (isDesktop) {
              manager?.service(tabId)?.nav(action);
            } else {
              void headless?.service(tabId)?.nav(action);
            }
          },
          input: (tabId, event) => {
            if (!isDesktop && headless?.isControlled(tabId)) {
              void headless.service(tabId)?.dispatchInput(event);
            }
          }
        })
      )
    };
  }
};
