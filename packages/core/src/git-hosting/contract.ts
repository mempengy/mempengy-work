// What a git provider is to the core. A provider is a feature's `gitProviders` entry: data about how its host signs in, how git and its
// API are reached, and how to read its URLs, plus small adapters that call its API. The core runs every sign-in, keeps every secret, and
// hands providers an HTTP client that is already signed in. Nothing in the core names a provider.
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
import type { GitAuthMethod, GitRemoteRepo, GitServerOrigin } from '@mempengy/shared/git-hosting/types';

/** An OAuth app registered on a server for this app. A secret is only ever set by the administrator, and only used on a Hub. */
export interface GitOAuthClient {
  clientId: string;
  clientSecret?: string;
  scopes?: string[];
}

/** One place a provider runs: github.com, a GitHub Enterprise host, a company GitLab. */
export interface GitServer {
  id: string;
  providerId: string;
  /** Origin plus any path the server lives under, no slash at the end: `https://gitlab.corp.com`. */
  baseUrl: string;
  host: string;
  label: string;
  origin: GitServerOrigin;
  oauthClient?: GitOAuthClient;
}

/** A public server a provider brings with it, such as github.com. */
export interface PublicServer {
  id: string;
  baseUrl: string;
  label: string;
}

/** A `fetch` that is signed in to one account on one server, and reaches only that server's API origins. */
export type GitHttp = typeof fetch;

export interface GitIdentity {
  /** How the host names the account, such as `@mhilmy`. */
  handle?: string;
  /** The scopes the host reported for the token, space-separated. */
  scopes?: string;
}

export interface GitOAuthEndpoints {
  token: string;
  /** For `pkce`. */
  authorize?: string;
  /** For `device`. */
  device?: string;
  /** Where a client can be registered for this app without an administrator (RFC 7591), if the host allows it. */
  register?: string;
}

export interface GitOAuthSpec {
  flow: 'device' | 'pkce';
  endpoints(server: GitServer): GitOAuthEndpoints;
  scopes: string[];
  /** `confidential`: the host needs a client secret. Those apps only sign in on a Hub, which keeps the secret. */
  clientType: 'public' | 'confidential';
  /** How a confidential client sends its secret to the token endpoint. Default `body` (`client_secret` field); `basic` uses HTTP Basic auth. */
  clientAuth?: 'body' | 'basic';
  /** How the token endpoint wants its body. Default `form`. */
  encoding?: 'form' | 'json';
  /** The app this project registered on a public server, if any. */
  builtInClientId?(server: GitServer): string | undefined;
}

export interface GitAuthSpec {
  /** What the sign-in dialog offers, in this order. */
  methods: GitAuthMethod[];
  oauth?: GitOAuthSpec;
  /** Scope sets a token must hold one of to be useful, such as `[['api'], ['read_api']]`. Empty or left out: any. */
  requiredScopes?: string[][];
  /** Where a person makes a token, and where an administrator registers an OAuth app. */
  setupHelp(server: GitServer): { tokenUrl: string; appRegistrationUrl: string };
}

export interface GitTransport {
  /** The user name git sends with a token. Password accounts send their own. */
  cloneUsername: string;
  /** Where the host's API lives: an account's token is sent to these origins and the server's own, nowhere else. */
  apiOrigins(server: GitServer): string[];
  /** Whether a request path is the host's API, which takes a bearer token, or git, which takes Basic. */
  isApiPath(path: string): boolean;
  /** Dummy CLI environment variables set when commands run through the egress proxy so CLIs start without a local login. */
  cliEnv?: Record<string, string>;
}

export interface GitRemoteMatcher {
  /** Whether a host is one of this provider's, when no server claims it yet. Used to offer a server for an unknown remote. */
  recognizesHost?(host: string): boolean;
  /** A change request's address on this server, read into its parts. `path` is under the server's own path. */
  parseChangeRequestPath(server: GitServer, path: string): Omit<ChangeRequestRef, 'serverId'> | null;
  /** The address people open a repository at. */
  repoUrl(server: GitServer, slug: string): string;
  /** The address git clones a repository from. */
  cloneUrl(server: GitServer, slug: string): string;
}

/** The host's review API. Every call gets the signed-in client for the server its refs name. */
export interface GitReviewApi {
  filters: ReviewFilter[];
  listRepos(http: GitHttp, server: GitServer): Promise<ReviewRepo[]>;
  listChangeRequests(http: GitHttp, server: GitServer, query: ChangeRequestQuery): Promise<ChangeRequestSummary[]>;
  loadChangeRequest(http: GitHttp, server: GitServer, request: ChangeRequestRef): Promise<ChangeRequest>;
  findChangeRequestByCommit(http: GitHttp, server: GitServer, repo: RepoRef, sha: string, context: CommitContext): Promise<ChangeRequestMatch | null>;
  createThread(http: GitHttp, server: GitServer, input: NewThread): Promise<CommentThread>;
  reply(http: GitHttp, server: GitServer, input: ThreadReply): Promise<CommentThread>;
  setResolved(http: GitHttp, server: GitServer, thread: ThreadRef, isResolved: boolean): Promise<boolean>;
  deleteComment(http: GitHttp, server: GitServer, comment: CommentRef): Promise<void>;
  /** The file at a commit, or an empty string when it does not exist there. */
  readFile(http: GitHttp, server: GitServer, repo: RepoRef, path: string, ref: string): Promise<string>;
  /** `git blame` style lines for a range, or undefined when the host has no blame API. */
  blame?(http: GitHttp, server: GitServer, repo: RepoRef, ref: string, path: string, lines: LineRange): Promise<string>;
}

export interface GitProvider {
  /** Kept on accounts and servers. Lower case letters, digits and dashes. */
  id: string;
  publicServers: PublicServer[];
  /** Whether people and administrators may add servers of this provider at their own address. */
  canSelfHost: boolean;
  auth: GitAuthSpec;
  transport: GitTransport;
  remotes: GitRemoteMatcher;
  /** Who a token belongs to. Throws when the host refuses it. */
  identify(http: GitHttp, server: GitServer): Promise<GitIdentity>;
  /** The repositories an account can reach, for picking one to clone. */
  repos?(http: GitHttp, server: GitServer, query?: string): Promise<GitRemoteRepo[]>;
  review?: GitReviewApi;
}

/** Checks a provider's shape where it is declared, so a mistake shows up at build time and in the provider contract test. */
export function defineGitProvider(provider: GitProvider): GitProvider {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(provider.id)) {
    throw new Error(`A git provider id is lower case letters, digits and dashes: "${provider.id}".`);
  }

  if (provider.auth.methods.includes('oauth') && !provider.auth.oauth) {
    throw new Error(`Git provider "${provider.id}" offers OAuth but says nothing of how.`);
  }

  return provider;
}
