// The git hosting a person sees: the servers they can sign in to and the accounts they signed in with. Secrets never appear here.

/** How an account was signed in. `token` is a personal access token; `password` is plain HTTPS git with a user name. */
export type GitAuthMethod = 'oauth' | 'token' | 'password';

/** Where a server comes from: a provider's public one (github.com), the administrator's configuration, or the person. */
export type GitServerOrigin = 'public' | 'admin' | 'user';

export interface GitServerInfo {
  id: string;
  providerId: string;
  baseUrl: string;
  host: string;
  label: string;
  origin: GitServerOrigin;
  /** The sign-in methods offered here, in the provider's order. `oauth` is left out when no OAuth app can be found for this server. */
  methods: GitAuthMethod[];
  /** Whether code review can list and open change requests here. */
  canReview: boolean;
  /** Where a person makes a token on this server. */
  tokenUrl: string;
  /** Where an administrator registers an OAuth app on this server. */
  appRegistrationUrl: string;
  /** Set when the administrator's entry for this server is wrong: why, in words. Nobody can sign in until it is fixed. */
  problem?: string;
  /** For a server the person added: the OAuth client id they gave, if any. */
  clientId?: string;
}

export interface GitAccountInfo {
  id: string;
  serverId: string;
  providerId: string;
  host: string;
  label: string;
  method: GitAuthMethod;
  /** For `password` accounts only. */
  username: string;
  /** Who the host says the token belongs to, such as `@mhilmy`, when known. */
  identity: string;
  /** Space-separated scopes the host reported. */
  scopes: string;
  /** The part of the host's paths it is for, such as `acme/`. Empty for all of them. */
  pathPrefix: string;
  /** Chats may use it without asking first. */
  isAutoApproved: boolean;
  /** The host turned it down: it needs a new sign-in. */
  needsSignIn: boolean;
  createdAt: number;
}

/** What the person sees of git hosting: servers, accounts, what the administrator allows, and what was used lately. */
export interface GitHostingView {
  servers: GitServerInfo[];
  /** The providers here, and whether a server of each may be added at its own address and signed in to in the browser. */
  providers: { id: string; canSelfHost: boolean; hasOAuth: boolean }[];
  accounts: GitAccountInfo[];
  /** False when the server cannot keep a secret safely (no encryption key) or the administrator turned accounts off. */
  canAdd: boolean;
  /** Why not, in words. */
  reason: string;
  /** Set when the local admin config file (`git.yaml`) could not be read: why, in words. */
  configProblem?: string;
  /** Whether the person may add servers of their own (self-hosted ones). */
  canAddServers: boolean;
  /** When not empty, the only hosts that may be used. */
  allowedHosts: string[];
  /** When not empty, pushes may only touch branches starting with this. */
  pushBranchPrefix: string;
  /** The redirect URI to give a host when registering an OAuth app for this app. */
  oauthRedirectUri: string;
  /** Whether a chat has to be allowed before it may use an account. */
  isApprovalRequired: boolean;
  uses: { accountId: string; host: string; method: string; path: string; outcome: string; at: number }[];
}

/** A self-hosted server the person adds. */
export interface GitServerDraft {
  providerId: string;
  baseUrl: string;
  label?: string;
  /** The OAuth client id of an app registered on that server for this app. */
  clientId?: string;
}

/** A token or password the person saves. The secret goes to the server and is not shown again. */
export interface GitAccountDraft {
  serverId: string;
  method: 'token' | 'password';
  label?: string;
  pathPrefix?: string;
  /** For `password` only. */
  username?: string;
  secret: string;
  isAutoApproved?: boolean;
}

export interface GitAccountUpdate {
  label?: string;
  pathPrefix?: string;
  username?: string;
  /** A new token or password: the account is checked again with it. */
  secret?: string;
  isAutoApproved?: boolean;
}

export interface GitOAuthStartRequest {
  serverId: string;
  label?: string;
  pathPrefix?: string;
  /** When set, signs this account in again instead of making a new one. */
  accountId?: string;
}

export interface GitOAuthFlowStart {
  flowId: string;
  /** `token_required`: this server has no OAuth app; `reason` says so, and the person is asked for a token. */
  kind: 'device' | 'pkce' | 'token_required';
  userCode?: string;
  verificationUri?: string;
  expiresAt?: number;
  reason?: string;
}

export interface GitOAuthFlowEvent {
  flowId: string;
  serverId: string;
  status: 'completed' | 'error';
  account?: GitAccountInfo;
  error?: string;
}

export interface GitVerifyResult {
  isValid: boolean;
  identity?: string;
  scopes?: string;
  error?: string;
}

export interface GitRemoteRepo {
  id: string;
  fullName: string;
  name: string;
  cloneUrl: string;
  webUrl: string;
  isPrivate: boolean;
  defaultBranch?: string;
  language?: string;
}
