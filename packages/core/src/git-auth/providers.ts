import { isSafeAuthUrl } from '../agent/providers/auth/device-code';
import type { GitCredentialVerifyResult, GitRemoteRepo } from '@mempengy/shared/ipc/settings';
import { theme } from '@mempengy/themes/active';
import type { GitCredentialKind } from '../git-credentials';

export const GITLAB_LOOPBACK_PORT = 43821;
export const GITLAB_CALLBACK_PATH = '/callback';
export const GITLAB_REDIRECT_URI = `http://127.0.0.1:${GITLAB_LOOPBACK_PORT}${GITLAB_CALLBACK_PATH}`;

export const DEFAULT_GITHUB_CLIENT_ID = process.env.MEMPENGY_GITHUB_OAUTH_CLIENT_ID || 'Ov23lirFU9DcBeEOZ71S';
export const DEFAULT_GITLAB_CLIENT_ID = process.env.MEMPENGY_GITLAB_OAUTH_CLIENT_ID || 'fe7a50c0b76e58637d83c946ae0020d9839f9f63cc0c67491da55fbb993cb83f';

export function parseScopes(raw: unknown): Set<string> {
  if (typeof raw !== 'string') {
    return new Set();
  }

  return new Set(
    raw
      .split(/[\s,]+/)
      .map((entry) => entry.trim())
      .filter(Boolean)
  );
}

export function hasGitLabApiReadScope(raw: string | undefined): boolean {
  const scopes = parseScopes(raw);

  return scopes.has('api') || scopes.has('read_api');
}

export function hasGitLabFullApiScope(raw: string | undefined): boolean {
  return parseScopes(raw).has('api');
}

export function githubApiBase(host: string, baseUrl: string): string {
  if (host === 'github.com') {
    return 'https://api.github.com';
  }

  const origin = (baseUrl || `https://${host}`).replace(/\/+$/, '');

  return `${origin}/api/v3`;
}

export function gitlabApiBase(host: string, baseUrl: string): string {
  const origin = (baseUrl || `https://${host}`).replace(/\/+$/, '');

  return `${origin}/api/v4`;
}

export async function fetchGitHubAccount(
  host: string,
  baseUrl: string,
  accessToken: string,
  fetchFn: typeof fetch,
  signal?: AbortSignal
): Promise<{ account?: string; scopes?: string } | null> {
  try {
    const response = await fetchFn(`${githubApiBase(host, baseUrl)}/user`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/vnd.github+json', 'User-Agent': 'mempengy-work' },
      signal: signal ?? AbortSignal.timeout(15_000)
    });
    if (!response.ok) {
      return null;
    }

    const body = (await response.json()) as { login?: string };
    const scopes = response.headers.get('x-oauth-scopes') ?? undefined;

    return { account: body.login ? `@${body.login}` : undefined, scopes };
  } catch {
    return null;
  }
}

export async function fetchGitLabAccount(
  host: string,
  baseUrl: string,
  accessToken: string,
  fetchFn: typeof fetch,
  signal?: AbortSignal
): Promise<{ account?: string; scopes?: string } | null> {
  try {
    const response = await fetchFn(`${gitlabApiBase(host, baseUrl)}/user`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      signal: signal ?? AbortSignal.timeout(15_000)
    });
    if (!response.ok) {
      return null;
    }

    const body = (await response.json()) as { username?: string };
    const scopes = response.headers.get('x-oauth-scopes') ?? undefined;

    return { account: body.username ? `@${body.username}` : undefined, scopes };
  } catch {
    return null;
  }
}

export async function verifyGitToken(
  kind: GitCredentialKind,
  host: string,
  baseUrl: string,
  secret: string,
  fetchFn: typeof fetch
): Promise<GitCredentialVerifyResult> {
  if (kind === 'password') {
    return { isValid: true };
  }

  if (kind === 'github') {
    const response = await fetchFn(`${githubApiBase(host, baseUrl)}/user`, {
      headers: { Authorization: `Bearer ${secret}`, Accept: 'application/vnd.github+json', 'User-Agent': 'mempengy-work' },
      signal: AbortSignal.timeout(15_000)
    });
    if (!response.ok) {
      return {
        isValid: false,
        error: response.status === 401 || response.status === 403 ? 'GitHub rejected this token.' : `GitHub returned HTTP ${response.status}.`
      };
    }

    const body = (await response.json()) as { login?: string };

    return {
      isValid: true,
      account: body.login ? `@${body.login}` : undefined,
      scopes: response.headers.get('x-oauth-scopes') ?? undefined
    };
  }

  const response = await fetchFn(`${gitlabApiBase(host, baseUrl)}/user`, {
    headers: { Authorization: `Bearer ${secret}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) {
    return {
      isValid: false,
      error: response.status === 401 || response.status === 403 ? 'GitLab rejected this token.' : `GitLab returned HTTP ${response.status}.`
    };
  }

  const grantedScopes = response.headers.get('x-oauth-scopes') ?? undefined;
  if (grantedScopes && !hasGitLabApiReadScope(grantedScopes)) {
    return {
      isValid: false,
      error: `This token is missing required API scopes (granted: ${grantedScopes}). Create a token with api and read_user scopes.`
    };
  }

  const body = (await response.json()) as { username?: string };

  return {
    isValid: true,
    account: body.username ? `@${body.username}` : undefined,
    scopes: grantedScopes
  };
}

export async function registerGitLabDynamicClient(
  baseUrl: string,
  label: string,
  redirectUri: string,
  fetchFn: typeof fetch
): Promise<{ clientId: string } | { clientId: null; reason: string }> {
  const unavailableReason = `${label} does not allow automatic OAuth registration. Sign in with a Personal Access Token instead.`;
  const registrationEndpoint = await discoverGitLabRegistrationEndpoint(baseUrl, fetchFn);
  if (!registrationEndpoint) {
    return { clientId: null, reason: unavailableReason };
  }

  try {
    const response = await fetchFn(registrationEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        client_name: theme.brand.appName,
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        scope: 'api read_user'
      }),
      signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) {
      return { clientId: null, reason: unavailableReason };
    }

    const body = (await response.json()) as { client_id?: unknown; scope?: unknown };
    const clientId = typeof body.client_id === 'string' && body.client_id.trim() ? body.client_id.trim() : null;
    if (!clientId) {
      return { clientId: null, reason: unavailableReason };
    }

    if (typeof body.scope === 'string' && body.scope.trim() && !hasGitLabFullApiScope(body.scope)) {
      return {
        clientId: null,
        reason: `${label} did not grant the required api scope for automatic OAuth (granted: ${body.scope.trim()}). Sign in with a Personal Access Token or a manual OAuth app instead.`
      };
    }

    return { clientId };
  } catch {
    return { clientId: null, reason: unavailableReason };
  }
}

async function discoverGitLabRegistrationEndpoint(baseUrl: string, fetchFn: typeof fetch): Promise<string | null> {
  const serverOrigin = new URL(baseUrl).origin;
  const discoveryUrls = [`${baseUrl}/.well-known/oauth-authorization-server`, `${baseUrl}/.well-known/openid-configuration`];

  for (const discoveryUrl of discoveryUrls) {
    try {
      const response = await fetchFn(discoveryUrl, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000)
      });
      if (!response.ok) {
        continue;
      }

      const body = (await response.json()) as { registration_endpoint?: unknown };
      if (typeof body.registration_endpoint === 'string' && isSafeAuthUrl(body.registration_endpoint)) {
        if (new URL(body.registration_endpoint).origin === serverOrigin) {
          return body.registration_endpoint;
        }
      }
    } catch {
      // Try next discovery URL
    }
  }

  return `${baseUrl}/oauth/register`;
}

export async function listRemoteRepos(
  kind: GitCredentialKind,
  host: string,
  baseUrl: string,
  secret: string,
  query: string | undefined,
  fetchFn: typeof fetch
): Promise<GitRemoteRepo[]> {
  if (kind === 'github') {
    const response = await fetchFn(`${githubApiBase(host, baseUrl)}/user/repos?per_page=50&sort=updated&affiliation=owner,collaborator,organization_member`, {
      headers: { Authorization: `Bearer ${secret}`, Accept: 'application/vnd.github+json', 'User-Agent': 'mempengy-work' },
      signal: AbortSignal.timeout(15_000)
    });
    if (!response.ok) {
      throw new Error(`Could not list repositories from ${host} (HTTP ${response.status}).`);
    }

    const items = (await response.json()) as Array<{
      id: number;
      full_name: string;
      name: string;
      clone_url: string;
      private: boolean;
      default_branch?: string;
      language?: string | null;
    }>;
    const needle = (query ?? '').trim().toLowerCase();

    return items
      .filter((repo) => !needle || repo.full_name.toLowerCase().includes(needle))
      .map((repo) => ({
        id: String(repo.id),
        fullName: repo.full_name,
        name: repo.name,
        cloneUrl: repo.clone_url,
        webUrl: repo.clone_url.replace(/\.git$/, ''),
        isPrivate: Boolean(repo.private),
        defaultBranch: repo.default_branch,
        language: repo.language ?? undefined
      }));
  }

  if (kind === 'gitlab') {
    const searchParam = query?.trim() ? `&search=${encodeURIComponent(query.trim())}` : '';
    const response = await fetchFn(`${gitlabApiBase(host, baseUrl)}/projects?membership=true&per_page=50&order_by=last_activity_at${searchParam}`, {
      headers: { Authorization: `Bearer ${secret}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000)
    });
    if (!response.ok) {
      throw new Error(`Could not list projects from ${host} (HTTP ${response.status}).`);
    }

    const items = (await response.json()) as Array<{
      id: number;
      path_with_namespace: string;
      name: string;
      http_url_to_repo: string;
      web_url: string;
      visibility?: string;
      default_branch?: string;
    }>;

    return items.map((project) => ({
      id: String(project.id),
      fullName: project.path_with_namespace,
      name: project.name,
      cloneUrl: project.http_url_to_repo,
      webUrl: project.web_url,
      isPrivate: project.visibility !== 'public',
      defaultBranch: project.default_branch
    }));
  }

  return [];
}
