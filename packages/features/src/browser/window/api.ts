import { browserContract } from '@mempengy/shared/features/browser/shared';
import { placeOf } from '@mempengy/shared/feature-api/shared';
import { contribClient, localContribClient } from '@mempengy/feature-api/renderer';

const routedBrowserApi = contribClient(browserContract);
const localBrowserApi = localContribClient(browserContract);

/**
 * The window's calls to the in-app browser. Local Desktop tabs (unscoped tab IDs, even inside a cloud chat)
 * talk directly to Desktop's `BrowserManager`; cloud headless tabs (scoped tab IDs) route to the cloud container.
 */
export const browserApi = {
  ...routedBrowserApi,
  open: (threadId: string, tabId: string, url?: string) =>
    placeOf(tabId) === null ? localBrowserApi.open(threadId, tabId, url) : routedBrowserApi.open(threadId, tabId, url),
  localWorking: () => localBrowserApi.working()
};
