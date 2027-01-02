// GitHub as a git provider: github.com, and GitHub Enterprise servers at their own address. People sign in with the device flow, or
// paste a token. An administrator may register an OAuth app on an Enterprise server and name it in the configuration.
import { defineGitProvider, type GitRemoteRepo, type GitServer } from '@mempengy/feature-api/main';
import { githubReview } from './review';
import { githubApiBase, isPublicGitHub } from './urls';

/** The OAuth app registered on github.com for this app. A build may bring its own. */
const BUILT_IN_CLIENT_ID = process.env.MEMPENGY_GITHUB_OAUTH_CLIENT_ID || 'Ov23lirFU9DcBeEOZ71S';

const API_HEADERS = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'mempengy-work' };

interface RepoDto {
  id: number;
  full_name: string;
  name: string;
  clone_url: string;
  html_url: string;
  private: boolean;
  default_branch?: string;
  language?: string | null;
}

function oauthBase(server: GitServer): string {
  return isPublicGitHub(server) ? 'https://github.com' : server.baseUrl;
}

export const githubProvider = defineGitProvider({
  id: 'github',
  publicServers: [{ id: 'github', baseUrl: 'https://github.com', label: 'GitHub' }],
  canSelfHost: true,
  auth: {
    methods: ['oauth', 'token'],
    oauth: {
      flow: 'device',
      clientType: 'public',
      scopes: ['repo', 'read:user'],
      endpoints: (server) => ({
        device: `${oauthBase(server)}/login/device/code`,
        token: `${oauthBase(server)}/login/oauth/access_token`
      }),
      builtInClientId: (server) => (isPublicGitHub(server) ? BUILT_IN_CLIENT_ID : undefined)
    },
    setupHelp: (server) => ({
      tokenUrl: `${oauthBase(server)}/settings/tokens`,
      appRegistrationUrl: `${oauthBase(server)}/settings/applications/new`
    })
  },
  transport: {
    cloneUsername: 'x-access-token',
    apiOrigins: (server) => (isPublicGitHub(server) ? ['https://api.github.com', 'https://uploads.github.com'] : [server.baseUrl]),
    isApiPath: (path) => path.startsWith('/api/') || path.startsWith('/graphql'),
    cliEnv: { GH_TOKEN: 'proxy-injected' }
  },
  remotes: {
    recognizesHost: (host) => host === 'github.com' || host.startsWith('github.'),
    parseChangeRequestPath: (_server, path) => {
      const match = /^([^/]+\/[^/]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(path);

      return match ? { slug: match[1], number: Number(match[2]) } : null;
    },
    repoUrl: (server, slug) => `${server.baseUrl}/${slug}`,
    cloneUrl: (server, slug) => `${server.baseUrl}/${slug}.git`
  },
  async identify(http, server) {
    const response = await http(`${githubApiBase(server)}/user`, { headers: API_HEADERS, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      throw new Error(
        response.status === 401 || response.status === 403 ? `${server.label} did not take this token.` : `${server.label} answered HTTP ${response.status}.`
      );
    }

    const body = (await response.json()) as { login?: string };

    return { handle: body.login ? `@${body.login}` : undefined, scopes: response.headers.get('x-oauth-scopes') ?? undefined };
  },
  async repos(http, server, query): Promise<GitRemoteRepo[]> {
    const response = await http(`${githubApiBase(server)}/user/repos?per_page=50&sort=updated&affiliation=owner,collaborator,organization_member`, {
      headers: API_HEADERS,
      signal: AbortSignal.timeout(15_000)
    });
    if (!response.ok) {
      throw new Error(`Could not list repositories from ${server.label} (HTTP ${response.status}).`);
    }

    const needle = (query ?? '').trim().toLowerCase();
    const items = (await response.json()) as RepoDto[];

    return items
      .filter((repo) => !needle || repo.full_name.toLowerCase().includes(needle))
      .map((repo) => ({
        id: String(repo.id),
        fullName: repo.full_name,
        name: repo.name,
        cloneUrl: repo.clone_url,
        webUrl: repo.html_url,
        isPrivate: Boolean(repo.private),
        defaultBranch: repo.default_branch,
        language: repo.language ?? undefined
      }));
  },
  review: githubReview
});
