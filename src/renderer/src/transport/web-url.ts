import { renderSurface } from '../surface';

export interface WebRoute {
  projectId: string | null;
  threadId: string | null;
}

/** Parses `/p/:projectId/t/:threadId`, `/t/:threadId`, or `/p/:projectId` from a browser pathname. */
export function parseWebPath(pathname: string): WebRoute {
  const projectThread = /^\/p\/([^/]+)\/t\/([^/]+)\/?$/.exec(pathname);
  if (projectThread) {
    return { projectId: decodeURIComponent(projectThread[1]), threadId: decodeURIComponent(projectThread[2]) };
  }

  const standalone = /^\/t\/([^/]+)\/?$/.exec(pathname);
  if (standalone) {
    return { projectId: null, threadId: decodeURIComponent(standalone[1]) };
  }

  const projectOnly = /^\/p\/([^/]+)\/?$/.exec(pathname);
  if (projectOnly) {
    return { projectId: decodeURIComponent(projectOnly[1]), threadId: null };
  }

  return { projectId: null, threadId: null };
}

/** Formats a canonical web URL path for a project/thread pair. */
export function formatWebPath(projectId: string | null | undefined, threadId: string | null | undefined): string {
  if (!threadId) {
    return '/';
  }

  if (projectId) {
    return `/p/${encodeURIComponent(projectId)}/t/${encodeURIComponent(threadId)}`;
  }

  return `/t/${encodeURIComponent(threadId)}`;
}

let isApplyingPopState = false;

/** Keeps the browser URL bar in sync with the active thread when running in Web App mode. */
export function syncWebUrl(projectId: string | null | undefined, threadId: string | null | undefined): void {
  if (renderSurface() !== 'web' || typeof window === 'undefined' || isApplyingPopState) {
    return;
  }

  const nextPath = formatWebPath(projectId, threadId);
  if (window.location.pathname !== nextPath) {
    window.history.pushState(null, '', nextPath);
  }
}

/** Subscribes to browser Back/Forward navigation in Web App mode. */
export function listenWebUrl(onRoute: (route: WebRoute) => void | Promise<void>): () => void {
  if (renderSurface() !== 'web' || typeof window === 'undefined') {
    return () => {};
  }

  const handler = () => {
    isApplyingPopState = true;
    void Promise.resolve(onRoute(parseWebPath(window.location.pathname))).finally(() => {
      isApplyingPopState = false;
    });
  };

  window.addEventListener('popstate', handler);

  return () => window.removeEventListener('popstate', handler);
}
