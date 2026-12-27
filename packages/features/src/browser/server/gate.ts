/** What one tab may open and how its address is shown. The manager makes one for the tab's chat. */

import { FILE_SCHEME } from '@mempengy/feature-api/main';
import { copy as browserCopy } from '@mempengy/shared/features/browser/copy';
import { isLocalHost, parseWebAddress } from './address';

export interface TabGate {
  /** The URL to load for what was typed or passed to a tool. Throws for what the chat may not open. */
  resolve(raw: string): Promise<URL>;
  /** Whether the page may take the tab from one address to another by itself. */
  isNavigationAllowed(from: string, to: string): boolean;
  /** The address as it is shown, in place of the one loaded. */
  display(url: string): string;
}

/** Without a chat to answer for the tab: public addresses, and local ones only where they are all permitted. */
export function openGate(allowLocal?: boolean): TabGate {
  return {
    resolve: async (raw) => {
      const url = parseWebAddress(raw);
      if (!allowLocal && isLocalHost(url.hostname)) {
        throw new Error(browserCopy.system.blockedAddress(url.host));
      }

      return url;
    },
    isNavigationAllowed: () => true,
    display: (url) => url
  };
}

const MAX_BLOCKED_SHOWN = 5;

/** Holds one tab to its gate: what the page does by itself, and what was stopped, to be told. */
export class TabGuard {
  private blocked = new Set<string>(); // requests of this page the guard stopped, not yet told

  constructor(
    private wc: Electron.WebContents,
    private gate: TabGate,
    navigate: (url: string) => Promise<unknown>
  ) {
    const refuse = (event: Electron.Event & { url: string }) => {
      if (!gate.isNavigationAllowed(wc.getURL(), event.url)) {
        event.preventDefault();
        this.noteBlocked(event.url);
      }
    };

    wc.on('will-frame-navigate', refuse);
    wc.on('will-redirect', refuse);

    // Popups open in this tab rather than spawning windows.
    wc.setWindowOpenHandler(({ url }) => {
      // A page names an address, never a path: only the app's caller may ask for a file.
      if ((/^https?:/i.test(url) || url.startsWith(`${FILE_SCHEME}:`)) && gate.isNavigationAllowed(wc.getURL(), url)) {
        void navigate(url).catch(() => {});
      }

      return { action: 'deny' };
    });
  }

  /** A new load forgets what the last page had stopped. */
  async resolve(raw: string): Promise<URL> {
    const url = await this.gate.resolve(raw);
    this.blocked.clear();

    return url;
  }

  address() {
    return this.gate.display(this.wc.getURL());
  }

  noteBlocked(url: string) {
    if (this.blocked.size < MAX_BLOCKED_SHOWN) {
      this.blocked.add(this.gate.display(url));
    }
  }

  /** What was stopped since the last time it was told, so a page with a missing script or font is not a mystery. */
  tellBlocked(): string {
    const addresses = [...this.blocked].join(', ');
    this.blocked.clear();

    return addresses ? `\n${browserCopy.system.blockedRequests(addresses)}` : '';
  }

  /** A load that failed: throws, unless the page was only replaced by another. */
  checkLoadError(error: unknown, host: string) {
    const message = String((error as { message?: string } | null)?.message);
    // The guard stopped where the address led, such as a redirect to something the chat may not open.
    if (message.includes('ERR_BLOCKED_BY_CLIENT')) {
      throw new Error(browserCopy.system.blockedRequests([...this.blocked].join(', ') || host));
    }

    if (!message.includes('ERR_ABORTED')) {
      throw error;
    }
  }
}
