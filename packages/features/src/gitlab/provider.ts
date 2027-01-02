// GitLab as a git provider: gitlab.com, and self-managed servers at their own address. People sign in in the browser (PKCE), where the
// server has an OAuth app for this app or lets one be registered, or paste a token.
import { defineGitProvider, type GitRemoteRepo } from '@mempengy/feature-api/main';
import { gitlabReview } from './review';

/** The OAuth app registered on gitlab.com for this app. A build may bring its own. */
const BUILT_IN_CLIENT_ID = process.env.MEMPENGY_GITLAB_OAUTH_CLIENT_ID || 'fe7a50c0b76e58637d83c946ae0020d9839f9f63cc0c67491da55fbb993cb83f';

interface ProjectDto {
  id: number;
  path_with_namespace: string;
  name: string;
  http_url_to_repo: string;
  web_url: string;
  visibility?: string;
  default_branch?: string;
}

export const gitlabProvider = defineGitProvider({
  id: 'gitlab',
  publicServers: [{ id: 'gitlab', baseUrl: 'https://gitlab.com', label: 'GitLab' }],
  canSelfHost: true,
  auth: {
    methods: ['oauth', 'token'],
    oauth: {
      flow: 'pkce',
      clientType: 'public',
      scopes: ['api', 'read_user'],
      endpoints: (server) => ({
        authorize: `${server.baseUrl}/oauth/authorize`,
        token: `${server.baseUrl}/oauth/token`,
        // GitLab 17.1 and later register an app for a sign-in here, where the administrator allows it.
        register: `${server.baseUrl}/oauth/register`
      }),
      builtInClientId: (server) => (server.host === 'gitlab.com' ? BUILT_IN_CLIENT_ID : undefined)
    },
    requiredScopes: [['api'], ['read_api']],
    setupHelp: (server) => ({
      tokenUrl: `${server.baseUrl}/-/user_settings/personal_access_tokens`,
      appRegistrationUrl: `${server.baseUrl}/admin/applications/new`
    })
  },
  transport: {
    cloneUsername: 'oauth2',
    apiOrigins: (server) => [server.baseUrl],
    isApiPath: (path) => /(^|\/)api\/v4\//.test(path) || path.startsWith('/api/'),
    cliEnv: { GITLAB_TOKEN: 'proxy-injected' }
  },
  remotes: {
    recognizesHost: (host) => host === 'gitlab.com' || host.startsWith('gitlab.'),
    parseChangeRequestPath: (_server, path) => {
      const match = /^(.+?)\/-\/merge_requests\/(\d+)(?:[/?#].*)?$/.exec(path);

      return match ? { slug: match[1], number: Number(match[2]) } : null;
    },
    repoUrl: (server, slug) => `${server.baseUrl}/${slug}`,
    cloneUrl: (server, slug) => `${server.baseUrl}/${slug}.git`
  },
  async identify(http, server) {
    const response = await http(`${server.baseUrl}/api/v4/user`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      throw new Error(
        response.status === 401 || response.status === 403 ? `${server.label} did not take this token.` : `${server.label} answered HTTP ${response.status}.`
      );
    }

    const body = (await response.json()) as { username?: string };

    return { handle: body.username ? `@${body.username}` : undefined, scopes: response.headers.get('x-oauth-scopes') ?? undefined };
  },
  async repos(http, server, query): Promise<GitRemoteRepo[]> {
    const search = query?.trim() ? `&search=${encodeURIComponent(query.trim())}` : '';
    const response = await http(`${server.baseUrl}/api/v4/projects?membership=true&per_page=50&order_by=last_activity_at${search}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000)
    });
    if (!response.ok) {
      throw new Error(`Could not list projects from ${server.label} (HTTP ${response.status}).`);
    }

    const items = (await response.json()) as ProjectDto[];

    return items.map((project) => ({
      id: String(project.id),
      fullName: project.path_with_namespace,
      name: project.name,
      cloneUrl: project.http_url_to_repo,
      webUrl: project.web_url,
      isPrivate: project.visibility !== 'public',
      defaultBranch: project.default_branch
    }));
  },
  review: gitlabReview
});
