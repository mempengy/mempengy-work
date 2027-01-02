import { browserContract } from '@mempengy/shared/features/browser/shared';
import { placeOf } from '@mempengy/shared/feature-api/shared';
import { contribClient, localContribClient } from '@mempengy/feature-api/renderer';

const routedBrowserApi = contribClient(browserContract);
const localBrowserApi = localContribClient(browserContract);

type BrowserClient = typeof routedBrowserApi & {
  localWorking: typeof localBrowserApi.working;
};

/**
 * The window's calls to the in-app browser. Local Desktop tabs (unscoped tab IDs, even inside a cloud chat)
 * talk directly to Desktop's `BrowserManager`; cloud headless tabs (scoped tab IDs) route to the cloud container.
 */
export const browserApi: BrowserClient = new Proxy({} as BrowserClient, {
  get: (_target, property: string) => {
    if (property === 'open') {
      return (threadId: string, tabId: string, url?: string) =>
        placeOf(tabId) === null ? localBrowserApi.open(threadId, tabId, url) : routedBrowserApi.open(threadId, tabId, url);
    }

    if (property === 'localWorking') {
      return localBrowserApi.working;
    }

    return routedBrowserApi[property as keyof typeof routedBrowserApi];
  }
});
