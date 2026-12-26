import { webSession } from './web-session';

export interface WebRoute {
  projectId: string | null;
  threadId: string | null;
}

/** Parses `/p/:projectId/t/:threadId` or `/t/:threadId` from a browser pathname. */
export function parseWebPath(pathname: string): WebRoute {
  const projectThread = /^\/p\/([^/]+)\/t\/([^/]+)\/?$/.exec(pathname);
  if (projectThread) {
    return { projectId: decodeURIComponent(projectThread[1]), threadId: decodeURIComponent(projectThread[2]) };
  }

  const standalone = /^\/t\/([^/]+)\/?$/.exec(pathname);
  if (standalone) {
    return { projectId: null, threadId: decodeURIComponent(standalone[1]) };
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

/** Keeps the browser URL bar in sync with the active thread when running in Web App mode. */
export function syncWebUrl(projectId: string | null | undefined, threadId: string | null | undefined): void {
  if (!webSession.value || typeof window === 'undefined') {
    return;
  }

  const nextPath = formatWebPath(projectId, threadId);
  if (window.location.pathname !== nextPath) {
    window.history.replaceState(null, '', nextPath);
  }
}
