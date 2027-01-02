// A test-only git provider in a single folder, proving that sign-in, clone auth, and code review work end-to-end
// without touching any other package or file.
import { defineGitProvider, type GitReviewApi } from '@mempengy/core/git-hosting/contract';

const forgeReview: GitReviewApi = {
  filters: [{ id: 'assigned', isDefault: true }, { id: 'open' }],
  async listRepos(http, server) {
    const response = await http(`${server.baseUrl}/api/repos`);
    const items = (await response.json()) as { slug: string }[];

    return items.map((item) => ({ slug: item.slug, label: item.slug }));
  },
  async listChangeRequests(http, server, query) {
    const response = await http(`${server.baseUrl}/api/crs?filter=${encodeURIComponent(query.filter)}`);

    return (await response.json()) as Awaited<ReturnType<GitReviewApi['listChangeRequests']>>;
  },
  async loadChangeRequest(http, server, request) {
    const response = await http(`${server.baseUrl}/api/repos/${request.slug}/crs/${request.number}`);

    return (await response.json()) as Awaited<ReturnType<GitReviewApi['loadChangeRequest']>>;
  },
  async findChangeRequestByCommit() {
    return null;
  },
  async createThread(_http, _server, input) {
    return {
      id: 't-1',
      filePath: input.filePath,
      side: input.side,
      lineStart: input.line,
      lineEnd: input.line,
      isResolved: false,
      isRemote: true,
      comments: [{ id: 'c-1', author: 'forge-user', body: input.body, createdAt: 1, isOwn: true }]
    };
  },
  async reply(_http, _server, input) {
    return {
      id: input.threadId,
      filePath: 'a.ts',
      side: 'new',
      lineStart: 1,
      lineEnd: 1,
      isResolved: false,
      isRemote: true,
      comments: [{ id: 'c-2', author: 'forge-user', body: input.body, createdAt: 2, isOwn: true }]
    };
  },
  async setResolved(_http, _server, _thread, isResolved) {
    return isResolved;
  },
  async deleteComment() {},
  async readFile(http, server, repo, path, ref) {
    const response = await http(`${server.baseUrl}/api/repos/${repo.slug}/files/${path}?ref=${ref}`);

    return response.ok ? response.text() : '';
  }
};

export const forgeProvider = defineGitProvider({
  id: 'forge',
  publicServers: [{ id: 'forge', baseUrl: 'https://forge.example', label: 'Forge' }],
  canSelfHost: true,
  auth: {
    methods: ['token'],
    setupHelp: (server) => ({
      tokenUrl: `${server.baseUrl}/settings/tokens`,
      appRegistrationUrl: `${server.baseUrl}/settings/apps`
    })
  },
  transport: {
    cloneUsername: 'forge-token',
    apiOrigins: (server) => [server.baseUrl],
    isApiPath: (path) => path.startsWith('/api/')
  },
  remotes: {
    recognizesHost: (host) => host === 'forge.example',
    parseChangeRequestPath: (_server, path) => {
      const match = /^([^/]+\/[^/]+)\/cr\/(\d+)(?:[/?#].*)?$/.exec(path);

      return match ? { slug: match[1], number: Number(match[2]) } : null;
    },
    repoUrl: (server, slug) => `${server.baseUrl}/${slug}`,
    cloneUrl: (server, slug) => `${server.baseUrl}/${slug}.git`
  },
  async identify(http, server) {
    const response = await http(`${server.baseUrl}/api/me`);
    if (!response.ok) {
      throw new Error('Unauthorized');
    }

    const body = (await response.json()) as { handle: string };

    return { handle: body.handle };
  },
  review: forgeReview
});
