import { BrowserWindow } from 'electron';
import type { Deps, Handlers } from './types';
import { copy } from '../../themes/active';

/** The `browser` channels. */
export const browserHandlers = ({ getBrowser, capture }: Deps) =>
  ({
    'browser:open': (_e, threadId, tabId, url) => {
      const manager = getBrowser();
      if (!manager) {
        throw new Error(copy.system.browserUnavailable);
      }

      return manager.open(threadId, tabId, url);
    },
    'browser:close': (_e, tabId) => getBrowser()?.close(tabId),
    'browser:bounds': (e, tabId, rect) => getBrowser()?.setBounds(tabId, rect, BrowserWindow.fromWebContents(e.sender) ?? undefined),
    'browser:screenshot': (_e, tabId) => getBrowser()?.service(tabId)?.screenshot() ?? Promise.resolve(''),
    'browser:still': (_e, tabId, size) => getBrowser()?.service(tabId)?.still(size) ?? Promise.resolve(''),
    'browser:navigate': async (_e, tabId, url) => {
      const svc = getBrowser()?.service(tabId);
      await svc?.navigate(url);

      return svc?.wc.getURL();
    },
    'browser:working': () => getBrowser()?.workingTabs() ?? [],
    'capture:choose': (_e, source) => capture.choose(source),
    'browser:control': (_e, tabId, on) => getBrowser()?.control(tabId, on),
    'browser:nav': (_e, tabId, action) => getBrowser()?.service(tabId)?.nav(action)
  }) satisfies Partial<Handlers>;
