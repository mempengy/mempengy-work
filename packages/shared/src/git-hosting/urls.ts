// Reading the addresses of git servers and repositories, the same for every host.

/** The host of an address or a bare host name, lower case: `https://GitLab.Corp.com/x` and `gitlab.corp.com` are both `gitlab.corp.com`. */
export function hostOf(raw: string): string {
  try {
    return new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
  } catch {
    return raw.trim().toLowerCase();
  }
}

/** A server's address as its origin plus any path it lives under, with no slash at the end: `https://git.corp.com/gitlab`. */
export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  const parsed = new URL(/^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);

  return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
}

/** The host and path of a git remote, SSH (`git@host:acme/app.git`) or HTTPS. The path has no `.git` and no slashes at its ends. */
export function parseRemoteUrl(remoteUrl: string): { host: string; path: string } | null {
  const trimmed = remoteUrl.trim();
  let host = '';
  let path = '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      host = parsed.hostname.toLowerCase();
      path = parsed.pathname;
    } catch {
      return null;
    }
  } else {
    const ssh = /^(?:ssh:\/\/)?(?:[^@]+@)?([^:/]+)(?::\d+)?[:/](.+)$/.exec(trimmed);
    if (!ssh) {
      return null;
    }

    host = ssh[1].toLowerCase();
    path = ssh[2];
  }

  const cleanPath = path
    .replace(/^\/+/, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');

  return host && cleanPath.includes('/') ? { host, path: cleanPath } : null;
}

/** The part of `path` under a server that lives below the domain root (`/gitlab`), or null when it is not under it. */
export function pathUnder(baseUrl: string, path: string): string | null {
  const basePath = new URL(baseUrl).pathname.replace(/^\/+|\/+$/g, '');
  const clean = path.replace(/^\/+/, '');
  if (!basePath) {
    return clean;
  }

  return clean.toLowerCase().startsWith(`${basePath.toLowerCase()}/`) ? clean.slice(basePath.length + 1) : null;
}
