import type { GitAccountInfo, GitOAuthFlowEvent } from '@mempengy/shared/git-hosting/types';

/** Subscribes to a `gitHosting:*` push event for either local (`placeId === null`) or a connected Cloud place. */
export function onGitHostingEvent(
  placeId: string | null,
  handlers: {
    onFlow?: (event: GitOAuthFlowEvent) => void;
    onChanged?: () => void;
  }
): () => void {
  const bridge = window.pengy;
  if (!bridge) {
    return () => undefined;
  }

  const unsubscribers: Array<() => void> = [];
  if (!placeId) {
    if (handlers.onFlow) {
      unsubscribers.push(bridge.on('gitHosting:authFlow', handlers.onFlow));
    }

    if (handlers.onChanged) {
      unsubscribers.push(bridge.on('gitHosting:changed', () => handlers.onChanged?.()));
    }
  } else {
    unsubscribers.push(
      bridge.on('places:event', (wrapped) => {
        if (wrapped.placeId !== placeId) {
          return;
        }

        if (wrapped.channel === 'gitHosting:authFlow') {
          handlers.onFlow?.(wrapped.payload as GitOAuthFlowEvent);
        } else if (wrapped.channel === 'gitHosting:changed') {
          handlers.onChanged?.();
        }
      })
    );
  }

  return () => {
    for (const unsubscribe of unsubscribers) {
      unsubscribe();
    }
  };
}

/** Extracts normalized host and repository path from HTTPS, SSH, or `host/owner/repo` shorthand. */
export function parseGitSourceUrl(raw: string): { host: string; path: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  const scpMatch = /^[^@\s]+@([A-Za-z0-9.-]+):(.+)$/.exec(trimmed);
  if (scpMatch) {
    return {
      host: scpMatch[1].toLowerCase(),
      path: scpMatch[2]
        .replace(/^\/+/, '')
        .replace(/\.git$/i, '')
        .toLowerCase()
    };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);

      return {
        host: parsed.hostname.toLowerCase(),
        path: parsed.pathname
          .replace(/^\/+/, '')
          .replace(/\.git$/i, '')
          .toLowerCase()
      };
    } catch {
      return null;
    }
  }

  // Shorthand like `github.com/acme/app` or `acme/app`
  const parts = trimmed
    .replace(/^\/+/, '')
    .replace(/\.git$/i, '')
    .split('/')
    .filter(Boolean);
  if (parts.length >= 2 && parts[0].includes('.')) {
    return { host: parts[0].toLowerCase(), path: parts.slice(1).join('/').toLowerCase() };
  }

  return null;
}

/** Mirrors Core's longest-prefix account matching so ProjectDialog shows exact live auth status. */
export function matchAccountForSource(
  accounts: readonly GitAccountInfo[],
  source: { host: string; path: string }
): { matched: GitAccountInfo | null; expiredMatch: GitAccountInfo | null } {
  const matchesPath = (prefix: string) => {
    const cleanPrefix = prefix.replace(/^\/+/, '').replace(/\/+$/, '').toLowerCase();
    if (!cleanPrefix) {
      return true;
    }

    return source.path === cleanPrefix || source.path.startsWith(`${cleanPrefix}/`);
  };

  const candidates = accounts
    .filter((account) => account.host.toLowerCase() === source.host && matchesPath(account.pathPrefix))
    .sort((left, right) => right.pathPrefix.length - left.pathPrefix.length);

  const healthy = candidates.find((account) => !account.needsSignIn) ?? null;
  const expired = candidates.find((account) => account.needsSignIn) ?? null;

  return { matched: healthy, expiredMatch: healthy ? null : expired };
}

/** Translates raw Git HTTP proxy paths into a concise human verb + repo path. */
export function formatGitUseActivity(method: string, host: string, rawPath: string): { verb: string; repoPath: string } {
  let verb = 'Request';
  if (rawPath.endsWith('/git-receive-pack') || rawPath.includes('service=git-receive-pack')) {
    verb = 'Push';
  } else if (rawPath.endsWith('/git-upload-pack') || rawPath.includes('service=git-upload-pack')) {
    verb = 'Fetch';
  } else if (rawPath.includes('/info/lfs/')) {
    verb = 'LFS';
  } else if (rawPath.endsWith('/info/refs')) {
    verb = method === 'GET' ? 'Fetch' : 'Git';
  }

  const cleaned = rawPath
    .replace(/^\/+/, '')
    .replace(/\/(info\/refs|git-upload-pack|git-receive-pack|info\/lfs\/.*)$/, '')
    .replace(/\.git$/, '');

  return { verb, repoPath: cleaned ? `${host}/${cleaned}` : host };
}
