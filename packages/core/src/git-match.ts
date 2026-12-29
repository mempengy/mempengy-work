// Which credential a git address is under. Kept apart from where credentials are stored, so that a user's container can use it.
import type { GitCredential } from './git-credentials';

/** `https://GitHub.com/` and `github.com:443` are both `github.com`. */
export function normalizeGitHost(text: string): string {
  const withoutScheme = text
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '');
  const host = withoutScheme.split('/')[0].replace(/:\d+$/, '');
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host) || host.length > 190) {
    throw new Error('Write the host as a name such as github.com or gitlab.example.com.');
  }

  return host;
}

/** `/Acme`, `acme/` and `acme` are all `acme/`; `acme/app` stays `acme/app`. Empty means every path. */
export function normalizePathPrefix(text: string | undefined): string {
  const trimmed = (text ?? '')
    .trim()
    .toLowerCase()
    .replace(/^\/+/, '')
    .replace(/\.git$/, '');
  if (!trimmed || trimmed === '*') {
    return '';
  }

  const prefix = trimmed.replace(/\/\*$/, '').replace(/\/+$/, '');
  if (!/^[a-z0-9._~/-]+$/.test(prefix) || prefix.length > 190) {
    throw new Error('Write the path as an owner or a repository, such as acme or acme/app.');
  }

  return prefix.includes('/') ? prefix : `${prefix}/`;
}

/** Whether a request path (`/acme/app.git/info/refs`) falls under a prefix from `normalizePathPrefix`. */
export function isUnderPrefix(requestPath: string, prefix: string): boolean {
  if (!prefix) {
    return true;
  }

  const path = requestPath.replace(/^\/+/, '').toLowerCase();

  return prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}.git`);
}

/** The credential for a host and path among those given: the longest matching path prefix, skipping one that needs a new secret. */
export function bestMatch<Credential extends Pick<GitCredential, 'host' | 'pathPrefix' | 'needsSignIn'>>(
  all: readonly Credential[],
  host: string,
  requestPath: string
): Credential | null {
  const wanted = host.toLowerCase();
  const matching = all.filter((credential) => credential.host === wanted && !credential.needsSignIn && isUnderPrefix(requestPath, credential.pathPrefix));

  return matching.sort((first, second) => second.pathPrefix.length - first.pathPrefix.length)[0] ?? null;
}
