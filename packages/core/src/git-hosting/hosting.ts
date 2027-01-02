// Git hosting in one piece: the servers a person can sign in to, their accounts on them, the sign-ins, and what the administrator allows.
// The windows' channels, the egress proxy, the container's git address and the gateway all ask this; none of them names a provider.
import type {
  GitAccountDraft,
  GitAccountInfo,
  GitAccountUpdate,
  GitHostingView,
  GitOAuthFlowEvent,
  GitOAuthFlowStart,
  GitOAuthStartRequest,
  GitRemoteRepo,
  GitServerDraft,
  GitServerInfo,
  GitVerifyResult
} from '@mempengy/shared/git-hosting/types';
import type { AppDb } from '../domains';
import type { Cipher } from '../settings/secrets';
import { DEFAULT_EGRESS_POLICY, type EgressPolicy } from '../git-egress/egress';
import { GitAccounts, type GitUse } from './accounts';
import { GitAuthenticator, type GitOAuthPendingStore, type GitRedirect, type GitRenewalLock, type GitSecret } from './authenticator';
import { NO_ADMIN_SERVERS, type GitServersConfig } from './admin-config';
import type { GitProvider } from './contract';
import { GitServerDirectory, type ResolvedServer } from './directory';
import type { GitCommandEnv, GitHostingSource } from './feature-port';

export interface GitHostingOptions {
  db: AppDb;
  cipher: Cipher;
  providers: readonly GitProvider[];
  admin?: GitServersConfig;
  policy?: EgressPolicy;
  redirect: GitRedirect;
  appName: string;
  /** Whether this process may keep an OAuth app's client secret: a Hub may, a desktop app may not. */
  canKeepClientSecrets: boolean;
  /** Whether a wrong administrator entry stops the start, rather than being shown on the server it names. */
  isStrict?: boolean;
  /** Set when the local `git.yaml` file could not be read; surfaced in settings. */
  configProblem?: string;
  renewals?: GitRenewalLock;
  pendingStore?: GitOAuthPendingStore;
  fetchFn?: typeof fetch;
}

/** Where git hosting tells the people it serves what happened. */
export interface GitHostingEvents {
  openExternal(ownerId: string, url: string): void;
  flowEvent(ownerId: string, event: GitOAuthFlowEvent): void;
  /** An account or server was added, changed or removed. */
  changed(ownerId: string): Promise<void> | void;
}

const NO_EVENTS: GitHostingEvents = { openExternal: () => undefined, flowEvent: () => undefined, changed: () => undefined };
const TURNED_OFF = 'Your administrator has turned off git accounts.';
const NO_KEY = 'This server has no encryption key set, so it cannot keep a secret safely. Ask your administrator to set PENGY_SECRET_KEY.';

export class GitHosting {
  readonly policy: EgressPolicy;
  readonly directory: GitServerDirectory;
  readonly accounts: GitAccounts;
  readonly authenticator: GitAuthenticator;
  private readonly configProblem?: string;
  private events: GitHostingEvents = NO_EVENTS;

  constructor(options: GitHostingOptions) {
    this.policy = options.policy ?? DEFAULT_EGRESS_POLICY;
    this.configProblem = options.configProblem;
    this.directory = new GitServerDirectory(options.db, {
      providers: options.providers,
      admin: options.admin ?? NO_ADMIN_SERVERS,
      canKeepClientSecrets: options.canKeepClientSecrets,
      isStrict: !!options.isStrict
    });
    this.accounts = new GitAccounts(options.db, options.cipher, this.directory);
    this.authenticator = new GitAuthenticator({
      accounts: this.accounts,
      directory: this.directory,
      redirect: options.redirect,
      appName: options.appName,
      openExternal: (ownerId, url) => this.events.openExternal(ownerId, url),
      pushFlowEvent: (ownerId, event) => this.events.flowEvent(ownerId, event),
      changed: async (ownerId) => this.events.changed(ownerId),
      renewals: options.renewals,
      pendingStore: options.pendingStore,
      fetchFn: options.fetchFn
    });
  }

  /** Who hears of sign-ins and changes. Set once, by whoever serves the windows. */
  listen(events: GitHostingEvents): void {
    this.events = events;
  }

  async view(ownerId: string): Promise<GitHostingView> {
    const { allowUserCredentials, allowedHosts, requireApproval, pushBranchPrefix } = this.policy;
    const canStore = this.accounts.canStore();
    const servers = (await this.directory.list(ownerId)).filter((resolved) => this.isHostAllowed(resolved.server.host));
    const uses = await this.accounts.recentUses(ownerId, 30);

    return {
      servers: servers.map((resolved) => this.infoOf(resolved)),
      providers: this.directory.allProviders().map((provider) => ({
        id: provider.id,
        canSelfHost: provider.canSelfHost,
        hasOAuth: provider.auth.methods.includes('oauth')
      })),
      accounts: await this.list(ownerId),
      canAdd: allowUserCredentials && canStore,
      reason: !allowUserCredentials ? TURNED_OFF : canStore ? '' : NO_KEY,
      ...(this.configProblem ? { configProblem: this.configProblem } : {}),
      canAddServers: allowUserCredentials && this.directory.allowsUserServers,
      allowedHosts,
      pushBranchPrefix: pushBranchPrefix ?? '',
      oauthRedirectUri: this.authenticator.redirectUri,
      isApprovalRequired: requireApproval,
      uses: uses.map(({ accountId, host, method, path, outcome, at }) => ({ accountId, host, method, path, outcome, at }))
    };
  }

  /** What the person sees of a server. OAuth is left out where no OAuth app can be found for it, so the dialog asks for a token. */
  infoOf(resolved: ResolvedServer): GitServerInfo {
    const { server, provider, problem } = resolved;
    const canOAuth = this.directory.canOfferOAuth(resolved);
    let help = { tokenUrl: '', appRegistrationUrl: '' };
    if (!problem) {
      try {
        help = provider.auth.setupHelp(server);
      } catch {
        // leave empty when server URL cannot be formatted
      }
    }

    return {
      id: server.id,
      providerId: server.providerId,
      baseUrl: server.baseUrl,
      host: server.host,
      label: server.label,
      origin: server.origin,
      methods: provider.auth.methods.filter((method) => method !== 'oauth' || canOAuth),
      canReview: !!provider.review,
      tokenUrl: help.tokenUrl,
      appRegistrationUrl: help.appRegistrationUrl,
      ...(problem ? { problem } : {}),
      ...(server.origin === 'user' && server.oauthClient ? { clientId: server.oauthClient.clientId } : {})
    };
  }

  async addServer(ownerId: string, draft: GitServerDraft): Promise<GitServerInfo> {
    this.assertOn();
    const host = new URL(draft.baseUrl).hostname.toLowerCase();
    this.assertHostAllowed(host);
    const server = await this.directory.add(ownerId, draft);
    const resolved = await this.directory.get(ownerId, server.id);
    await this.events.changed(ownerId);

    return this.infoOf(resolved!);
  }

  /** Removes a server the person added, and their accounts on it. */
  async removeServer(ownerId: string, serverId: string): Promise<boolean> {
    const isRemoved = await this.directory.remove(ownerId, serverId);
    if (isRemoved) {
      await this.accounts.removeOnServer(ownerId, serverId);
      await this.events.changed(ownerId);
    }

    return isRemoved;
  }

  /** Saves a token or password. A token is checked with its host first, so a wrong one is never kept. */
  async addAccount(ownerId: string, draft: GitAccountDraft): Promise<GitAccountInfo> {
    this.assertOn();
    const resolved = await this.usableServer(ownerId, draft.serverId);
    if (!resolved.provider.auth.methods.includes(draft.method)) {
      throw new Error(`${resolved.server.label} does not take a ${draft.method === 'token' ? 'token' : 'password'}.`);
    }

    const checked = draft.method === 'token' ? await this.checkToken(resolved, draft.secret) : undefined;
    const account = await this.accounts.add(ownerId, {
      serverId: resolved.server.id,
      label: draft.label?.trim() || (checked?.identity ? `${resolved.server.label} (${checked.identity})` : resolved.server.label),
      method: draft.method,
      username: draft.username,
      secret: draft.secret,
      identity: checked?.identity,
      scopes: checked?.scopes,
      pathPrefix: draft.pathPrefix,
      isAutoApproved: draft.isAutoApproved
    });
    await this.events.changed(ownerId);

    return account;
  }

  async updateAccount(ownerId: string, accountId: string, update: GitAccountUpdate): Promise<GitAccountInfo> {
    const existing = await this.accounts.stored(ownerId, accountId);
    if (!existing) {
      throw new Error('That account is not here.');
    }

    const isNewToken = update.secret !== undefined && existing.account.method !== 'password';
    const checked = isNewToken ? await this.checkToken(existing.resolved, update.secret!) : undefined;
    const updated = await this.accounts.update(ownerId, accountId, {
      ...(update.label !== undefined ? { label: update.label } : {}),
      ...(update.pathPrefix !== undefined ? { pathPrefix: update.pathPrefix } : {}),
      ...(update.username !== undefined ? { username: update.username } : {}),
      ...(update.isAutoApproved !== undefined ? { isAutoApproved: update.isAutoApproved } : {}),
      // A pasted token replaces an OAuth sign-in: there is nothing left to renew.
      ...(update.secret !== undefined ? { secret: update.secret, refreshToken: '', expiresAt: null } : {}),
      ...(isNewToken ? { method: 'token' as const, identity: checked?.identity ?? '', scopes: checked?.scopes ?? '' } : {})
    });
    await this.events.changed(ownerId);

    return updated!;
  }

  async removeAccount(ownerId: string, accountId: string): Promise<boolean> {
    const isRemoved = await this.accounts.remove(ownerId, accountId);
    await this.events.changed(ownerId);

    return isRemoved;
  }

  async setAutoApproved(ownerId: string, accountId: string, isAutoApproved: boolean): Promise<boolean> {
    const updated = await this.accounts.update(ownerId, accountId, { isAutoApproved });
    await this.events.changed(ownerId);

    return !!updated;
  }

  /** Asks the host whether a saved account still works, and keeps what it says. */
  async verify(ownerId: string, accountId: string): Promise<GitVerifyResult> {
    const stored = await this.accounts.stored(ownerId, accountId);
    if (!stored) {
      throw new Error('That account is not here.');
    }

    if (stored.account.method === 'password') {
      return { isValid: true };
    }

    const secret = await this.authenticator.secretOf(ownerId, accountId);
    const result = secret ? await this.authenticator.verify(stored.resolved, secret.secret) : { isValid: false, error: 'Sign in again.' };
    await this.accounts.update(ownerId, accountId, {
      needsSignIn: !result.isValid,
      ...(result.isValid && result.identity ? { identity: result.identity } : {}),
      ...(result.isValid && result.scopes !== undefined ? { scopes: result.scopes } : {})
    });
    await this.events.changed(ownerId);

    return result;
  }

  async startOAuth(ownerId: string, request: GitOAuthStartRequest): Promise<GitOAuthFlowStart> {
    this.assertOn();
    await this.usableServer(ownerId, request.serverId);
    const existing = request.accountId ? await this.accounts.get(ownerId, request.accountId) : null;

    return this.authenticator.start(ownerId, request, existing);
  }

  cancelOAuth(flowId: string): void {
    this.authenticator.cancel(flowId);
  }

  /** The repositories an account can reach, for picking one to clone. Empty where the provider cannot list them. */
  async listRepos(ownerId: string, accountId: string, query?: string): Promise<GitRemoteRepo[]> {
    const stored = await this.accounts.stored(ownerId, accountId);
    if (!stored) {
      throw new Error('That account is not here.');
    }

    const { resolved } = stored;
    if (!resolved.provider.repos || stored.account.method === 'password') {
      return [];
    }

    return resolved.provider.repos(this.httpFor(ownerId, resolved, stored.account), resolved.server, query);
  }

  /** A `fetch` signed in as an account, that reaches only its server's API. A refusal marks the account for a new sign-in. */
  httpFor(ownerId: string, resolved: ResolvedServer, account: GitAccountInfo): typeof fetch {
    return this.authenticator.httpFor(
      resolved,
      async () => (await this.authenticator.secretOf(ownerId, account.id))?.secret ?? null,
      () => this.markNeedsSignIn(ownerId, account.id),
      account.method === 'oauth' ? async () => (await this.authenticator.secretOf(ownerId, account.id, true))?.secret ?? null : undefined
    );
  }

  /** What a person's feature port is built over: their usable servers and accounts, and clients signed in as them. */
  sourceFor(ownerId: string, gitEnv: () => Promise<GitCommandEnv>): GitHostingSource {
    return {
      servers: async () =>
        (await this.directory.list(ownerId))
          .filter((resolved) => !resolved.problem && this.isHostAllowed(resolved.server.host))
          .map((resolved) => ({ info: this.infoOf(resolved), server: resolved.server, provider: resolved.provider })),
      accounts: () => this.list(ownerId),
      httpFor: (entry, account) => this.httpFor(ownerId, entry, account),
      gitEnv
    };
  }

  /** The owner's accounts that may be used here: none when the administrator turned them off or the host is not allowed. */
  async list(ownerId: string): Promise<GitAccountInfo[]> {
    if (!this.policy.allowUserCredentials) {
      return [];
    }

    return (await this.accounts.list(ownerId)).filter((account) => this.isHostAllowed(account.host));
  }

  async find(ownerId: string, host: string, requestPath: string): Promise<GitAccountInfo | null> {
    if (!this.policy.allowUserCredentials) {
      return null;
    }

    const account = await this.accounts.find(ownerId, host, requestPath);
    if (!account || !this.isHostAllowed(account.host)) {
      return null;
    }

    return account;
  }

  /** The user name and a fresh secret of an account, for a request the core makes or passes on. */
  use(ownerId: string, accountId: string): Promise<GitSecret | null> {
    return this.authenticator.secretOf(ownerId, accountId);
  }

  /** The `Authorization` header for a request to an account's host or API origin: bearer for APIs, Basic for git. */
  authorizationFor(account: GitAccountInfo, path: string, secret: GitSecret, requestHost?: string): string {
    const provider = this.directory.provider(account.providerId);
    const isApiHost = Boolean(requestHost && requestHost.toLowerCase() !== account.host.toLowerCase());
    if (account.method !== 'password' && (isApiHost || provider?.transport.isApiPath(path))) {
      return `Bearer ${secret.secret}`;
    }

    return `Basic ${Buffer.from(`${secret.username}:${secret.secret}`).toString('base64')}`;
  }

  /** Dummy CLI environment variables contributed by registered providers for egress-proxied commands. */
  cliEnv(): Record<string, string> {
    const combined: Record<string, string> = {};
    for (const provider of this.directory.allProviders()) {
      if (provider.transport.cliEnv) {
        Object.assign(combined, provider.transport.cliEnv);
      }
    }

    return combined;
  }

  /** Where an account's token may be sent for API calls: its server and the provider's API origins. */
  async apiOriginsOf(ownerId: string, account: GitAccountInfo): Promise<string[]> {
    const resolved = await this.directory.get(ownerId, account.serverId);
    if (!resolved) {
      return [];
    }

    const origins = [new URL(resolved.server.baseUrl).origin, ...resolved.provider.transport.apiOrigins(resolved.server)];

    return [...new Set(origins.map((origin) => new URL(origin).origin))];
  }

  async hostsOf(ownerId: string): Promise<string[]> {
    if (!this.policy.allowUserCredentials) {
      return [];
    }

    const [all, servers] = await Promise.all([this.list(ownerId), this.directory.list(ownerId)]);
    const workingServerIds = new Set(all.filter((account) => !account.needsSignIn).map((account) => account.serverId));
    const hosts = new Set<string>();
    for (const resolved of servers) {
      if (!workingServerIds.has(resolved.server.id)) {
        continue;
      }

      hosts.add(resolved.server.host);
      for (const origin of resolved.provider.transport.apiOrigins(resolved.server)) {
        try {
          hosts.add(new URL(origin).hostname.toLowerCase());
        } catch {
          // ignore malformed origin
        }
      }
    }

    return [...hosts];
  }

  /** The hosts git may reach for this owner: every server's, within what the administrator allows. */
  async serverHostsOf(ownerId: string): Promise<string[]> {
    const servers = await this.directory.list(ownerId);

    return [...new Set(servers.map((resolved) => resolved.server.host))].filter((host) => this.isHostAllowed(host));
  }

  hasAny(): Promise<boolean> {
    return this.accounts.hasAny();
  }

  async markNeedsSignIn(ownerId: string, accountId: string): Promise<void> {
    await this.accounts.markNeedsSignIn(ownerId, accountId);
    await this.events.changed(ownerId);
  }

  recordUse(use: GitUse): Promise<void> {
    return this.accounts.recordUse(use);
  }

  dispose(): Promise<void> {
    return this.authenticator.dispose();
  }

  private isHostAllowed(host: string): boolean {
    return !this.policy.allowedHosts.length || this.policy.allowedHosts.includes(host.toLowerCase());
  }

  private assertOn(): void {
    if (!this.policy.allowUserCredentials) {
      throw new Error(TURNED_OFF);
    }

    if (!this.accounts.canStore()) {
      throw new Error(NO_KEY);
    }
  }

  private assertHostAllowed(host: string): void {
    if (!this.isHostAllowed(host)) {
      throw new Error(`Git accounts may only be used with: ${this.policy.allowedHosts.join(', ')}.`);
    }
  }

  private async usableServer(ownerId: string, serverId: string): Promise<ResolvedServer> {
    const resolved = await this.directory.get(ownerId, serverId);
    if (!resolved) {
      throw new Error('That git server is not here.');
    }

    if (resolved.problem) {
      throw new Error(resolved.problem);
    }

    this.assertHostAllowed(resolved.server.host);

    return resolved;
  }

  private async checkToken(resolved: ResolvedServer, token: string): Promise<{ identity?: string; scopes?: string }> {
    const result = await this.authenticator.verify(resolved, token.trim());
    if (!result.isValid) {
      throw new Error(result.error || `${resolved.server.label} did not take this token.`);
    }

    return { identity: result.identity, scopes: result.scopes };
  }
}
