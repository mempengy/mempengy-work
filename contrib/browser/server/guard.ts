/**
 * Checks every request of the browser's session, not only the addresses that are typed or passed to a tool: redirects, links and
 * what a page asks for by itself end up on this machine just as well.
 */
import { isLocalHost, loopbackPort } from './address';
import type { BrowserAccess } from './access';
import { FILE_SCHEME } from '../../../src/main/browser/file-scheme';

const parse = (address: string) => {
  try {
    return new URL(address);
  } catch {
    return null;
  }
};

const WEB = new Set(['http:', 'https:', 'ws:', 'wss:']);

/** A page served from this machine: one of the chat's servers or its files. */
const isLocalPage = (url: URL) => url.protocol === `${FILE_SCHEME}:` || (WEB.has(url.protocol) && isLocalHost(url.hostname));
const isPublicPage = (url: URL) => WEB.has(url.protocol) && !isLocalHost(url.hostname);

export interface PageRequest {
  url: string;
  /** The page asking: the tab's, then that of each frame down to the asking one. Empty for a request no tab made. */
  pages: string[];
  /** The chat of the tab that asks; undefined for a request no tab made, such as a service worker's. */
  threadId?: string;
  /** The tab's own navigation, as opposed to something a page loads. */
  isTopLevel: boolean;
}

export async function isRequestAllowed({ url, pages, threadId, isTopLevel }: PageRequest, access: BrowserAccess): Promise<boolean> {
  const target = parse(url);
  if (!target || target.protocol === 'file:') {
    return false;
  }

  if (!WEB.has(target.protocol)) {
    return true;
  }

  const askers = pages.map(parse).filter((page): page is URL => !!page);
  if (isLocalHost(target.hostname)) {
    const port = loopbackPort(target);
    // A public page may send the tab to the chat's server, but not read from it or post into it behind the user's back.
    const isFromPublic = !isTopLevel && askers.some(isPublicPage);

    if (!threadId || isFromPublic || port === null) {
      return false;
    }

    const ports = await access.listeningPorts(threadId);

    return ports.has(port);
  }

  if (!threadId) {
    return !askers.some(isLocalPage);
  }

  // Where the tab itself goes is judged by `isNavigationAllowed`, which can tell the app's navigation from the page's.
  return isTopLevel || !access.isOffline(threadId) || !askers.some(isLocalPage);
}

/** Whether a page may send its tab or a frame on: a local page of an offline chat may not take what it holds to the internet. */
export function isNavigationAllowed(from: string, to: string, threadId: string, access: BrowserAccess): boolean {
  const page = parse(from);
  const target = parse(to);

  return !(page && target && isLocalPage(page) && isPublicPage(target) && access.isOffline(threadId));
}

export interface GuardDeps {
  access: BrowserAccess;
  chatOf: (webContentsId: number) => string | undefined;
  onBlocked: (webContentsId: number, url: string) => void;
}

/** Puts the guard on a session. A session has one such listener, so calling it again replaces the last. */
export function guardSession(session: Electron.Session, { access, chatOf, onBlocked }: GuardDeps) {
  session.webRequest.onBeforeRequest((details, callback) => {
    const pages: string[] = [];
    try {
      pages.push(details.webContents?.getURL() ?? details.referrer);
      for (let frame = details.frame; frame && details.resourceType !== 'mainFrame'; frame = frame.parent) {
        pages.push(frame.url);
      }
    } catch {
      // The frame or tab is already gone; what was read of it still counts.
    }

    const threadId = details.webContentsId === undefined ? undefined : chatOf(details.webContentsId);
    const request = { url: details.url, pages, threadId, isTopLevel: details.resourceType === 'mainFrame' };
    void isRequestAllowed(request, access)
      .catch(() => false)
      .then((isAllowed) => {
        if (!isAllowed && details.webContentsId !== undefined) {
          onBlocked(details.webContentsId, details.url);
        }

        callback({ cancel: !isAllowed });
      });
  });
}
