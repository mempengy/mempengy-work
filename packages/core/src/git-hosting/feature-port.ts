// What a feature is given of git hosting (`FeatureContext.gitHosting`): the person's servers and accounts without their secrets, the
// remotes and change request addresses read into parts, and each server's review API with the signed-in client already bound. The same
// port is built over the core's own hosting on a desktop or Hub, and over the container's setup and the gateway in a container.
import type {
  ChangeRequest,
  ChangeRequestMatch,
  ChangeRequestQuery,
  ChangeRequestRef,
  ChangeRequestSummary,
  CommentRef,
  CommentThread,
  CommitContext,
  LineRange,
  NewThread,
  RepoRef,
  ReviewFilter,
  ReviewRepo,
  ThreadRef,
  ThreadReply
} from '@mempengy/shared/git-hosting/review';
import type { GitAccountInfo, GitServerInfo } from '@mempengy/shared/git-hosting/types';
import { parseRemoteUrl, pathUnder } from '@mempengy/shared/git-hosting/urls';
import { bestMatch } from '../git-match';
import type { GitHttp, GitProvider, GitServer } from './contract';

/** A server's review API, signed in with the person's account for it. */
export interface BoundReviewApi {
  serverId: string;
  filters: ReviewFilter[];
  listRepos(): Promise<ReviewRepo[]>;
  listChangeRequests(query: ChangeRequestQuery): Promise<ChangeRequestSummary[]>;
  loadChangeRequest(request: ChangeRequestRef): Promise<ChangeRequest>;
  findChangeRequestByCommit(repo: RepoRef, sha: string, context: CommitContext): Promise<ChangeRequestMatch | null>;
  createThread(input: NewThread): Promise<CommentThread>;
  reply(input: ThreadReply): Promise<CommentThread>;
  setResolved(thread: ThreadRef, isResolved: boolean): Promise<boolean>;
  deleteComment(comment: CommentRef): Promise<void>;
  readFile(repo: RepoRef, path: string, ref: string): Promise<string>;
  /** Undefined when the host has no blame API. */
  blame?(repo: RepoRef, ref: string, path: string, lines: LineRange): Promise<string>;
}

/** The environment a feature's own git commands run with, so that they use the person's accounts, and its release. */
export interface GitCommandEnv {
  env: Record<string, string>;
  release(): void;
}

export interface FeatureGitHosting {
  servers(): Promise<GitServerInfo[]>;
  accounts(): Promise<GitAccountInfo[]>;
  /** The server a git remote is on, and the repository's path there. Null for a remote on no server the person has. */
  matchRemote(url: string): Promise<RepoRef | null>;
  /** A change request's address read into its parts, on whichever server it is. */
  parseChangeRequestUrl(url: string): Promise<ChangeRequestRef | null>;
  repoUrl(repo: RepoRef): Promise<string | null>;
  cloneUrl(repo: RepoRef): Promise<string | null>;
  /** The review API of a server, signed in. Null when the provider has none or the person has no working account there. */
  review(serverId: string): Promise<BoundReviewApi | null>;
  /** For git commands the feature runs itself (a cache of clones): they go through the core, which adds the account. */
  gitEnv(): Promise<GitCommandEnv>;
}

/** A server as a port knows it: what the person sees, and what the provider's adapters are called with. */
export interface PortServer {
  info: GitServerInfo;
  server: GitServer;
  provider: GitProvider;
}

/** What the port is built over. */
export interface GitHostingSource {
  servers(): Promise<PortServer[]>;
  accounts(): Promise<GitAccountInfo[]>;
  /** A client signed in as this account, reaching only its server's API. */
  httpFor(entry: PortServer, account: GitAccountInfo): GitHttp;
  gitEnv(): Promise<GitCommandEnv>;
}

/** The account a review call goes with: the one for the repository when it is known, else the one for the whole server. */
function accountFor(accounts: readonly GitAccountInfo[], entry: PortServer, slug?: string): GitAccountInfo | null {
  const mine = accounts.filter((account) => account.serverId === entry.server.id && account.method !== 'password');
  if (slug) {
    return bestMatch(mine, entry.server.host, `/${slug}`);
  }

  const working = mine.filter((account) => !account.needsSignIn);

  return working.find((account) => !account.pathPrefix) ?? working[0] ?? null;
}

function slugOf(input: { repo?: RepoRef; request?: ChangeRequestRef; slug?: string }): string | undefined {
  return input.slug ?? input.request?.slug ?? input.repo?.slug;
}

export function createFeatureGitHosting(source: GitHostingSource): FeatureGitHosting {
  const entryOf = async (serverId: string) => (await source.servers()).find((entry) => entry.server.id === serverId);

  /** A client for a call about a repository: chosen per call, so an account for one owner's repositories is used only for them. */
  const clientFor = (entry: PortServer, slug?: string): GitHttp => {
    return async (input, init) => {
      const account = accountFor(await source.accounts(), entry, slug);
      if (!account) {
        throw new Error(`Sign in to ${entry.server.label} first.`);
      }

      return source.httpFor(entry, account)(input, init);
    };
  };

  const bind = (entry: PortServer): BoundReviewApi | null => {
    const api = entry.provider.review;
    if (!api) {
      return null;
    }

    const { server } = entry;

    return {
      serverId: server.id,
      filters: api.filters,
      listRepos: () => api.listRepos(clientFor(entry), server),
      listChangeRequests: (query) => api.listChangeRequests(clientFor(entry, query.repo), server, query),
      loadChangeRequest: (request) => api.loadChangeRequest(clientFor(entry, slugOf({ request })), server, request),
      findChangeRequestByCommit: (repo, sha, context) => api.findChangeRequestByCommit(clientFor(entry, repo.slug), server, repo, sha, context),
      createThread: (input) => api.createThread(clientFor(entry, input.request.slug), server, input),
      reply: (input) => api.reply(clientFor(entry, input.request.slug), server, input),
      setResolved: (thread, isResolved) => api.setResolved(clientFor(entry, thread.request.slug), server, thread, isResolved),
      deleteComment: (comment) => api.deleteComment(clientFor(entry, comment.request.slug), server, comment),
      readFile: (repo, path, ref) => api.readFile(clientFor(entry, repo.slug), server, repo, path, ref),
      ...(api.blame ? { blame: (repo, ref, path, lines) => api.blame!(clientFor(entry, repo.slug), server, repo, ref, path, lines) } : {})
    };
  };

  const matchRemote = async (url: string): Promise<RepoRef | null> => {
    const remote = parseRemoteUrl(url);
    if (!remote) {
      return null;
    }

    for (const { server } of await source.servers()) {
      const slug = server.host === remote.host ? pathUnder(server.baseUrl, remote.path) : null;
      if (slug) {
        return { serverId: server.id, slug };
      }
    }

    return null;
  };

  return {
    servers: async () => (await source.servers()).map((entry) => entry.info),
    accounts: () => source.accounts(),
    matchRemote,
    parseChangeRequestUrl: async (url) => {
      let parsed: URL;
      try {
        parsed = new URL(url.trim());
      } catch {
        return null;
      }

      for (const { server, provider } of await source.servers()) {
        const path = parsed.hostname.toLowerCase() === server.host ? pathUnder(server.baseUrl, parsed.pathname) : null;
        const found = path ? provider.remotes.parseChangeRequestPath(server, path) : null;
        if (found) {
          return { ...found, serverId: server.id };
        }
      }

      return null;
    },
    repoUrl: async (repo) => {
      const entry = await entryOf(repo.serverId);

      return entry ? entry.provider.remotes.repoUrl(entry.server, repo.slug) : null;
    },
    cloneUrl: async (repo) => {
      const entry = await entryOf(repo.serverId);

      return entry ? entry.provider.remotes.cloneUrl(entry.server, repo.slug) : null;
    },
    review: async (serverId) => {
      const entry = await entryOf(serverId);
      if (!entry || !accountFor(await source.accounts(), entry)) {
        return null;
      }

      return bind(entry);
    },
    gitEnv: () => source.gitEnv()
  };
}
