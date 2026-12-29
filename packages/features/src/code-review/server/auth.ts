import { randomBytes, randomUUID } from 'node:crypto';
import {
  buildPkceAuthorizeUrl,
  DeviceAuthError,
  exchangePkceCode,
  generatePkcePair,
  isSafeAuthUrl,
  listenForPkceCallback,
  pollDeviceToken,
  refreshAccessToken,
  startDeviceAuth,
  type DeviceCodeFlowConfig,
  type FeatureContext,
  type OAuthTokenResult,
  type PkceFlowConfig
} from '@mempengy/feature-api/main';
import { normalizeBaseUrl, normalizeHost } from '@mempengy/shared/features/code-review/common/remote-url';
import type { AuthFlowStart, AuthStatus, CodeReviewConfigView, DiffLayout, GitLabServerView } from '@mempengy/shared/features/code-review/common/types';
import { codeReviewContract } from '@mempengy/shared/features/code-review/shared';
import { theme } from '@mempengy/shared/feature-api/shared';
import { settleWithin } from './settle';

export const GITLAB_LOOPBACK_PORT = 43821;
export const GITLAB_CALLBACK_PATH = '/callback';
export const GITLAB_REDIRECT_URI = `http://127.0.0.1:${GITLAB_LOOPBACK_PORT}${GITLAB_CALLBACK_PATH}`;

const DEFAULT_GITHUB_CLIENT_ID = process.env.MEMPENGY_GITHUB_OAUTH_CLIENT_ID || 'Ov23lirFU9DcBeEOZ71S';
const DEFAULT_GITLAB_CLIENT_ID = process.env.MEMPENGY_GITLAB_OAUTH_CLIENT_ID || 'fe7a50c0b76e58637d83c946ae0020d9839f9f63cc0c67491da55fbb993cb83f';

export interface GitLabServerConfig {
  id: string;
  baseUrl: string;
  label: string;
  /** Populated automatically via OAuth 2.0 Dynamic Client Registration for self-hosted servers. */
  clientId?: string;
}

export interface CodeReviewSettings {
  diffLayout: DiffLayout;
  showPrivateNotes: boolean;
  reviewModel: string | null;
  reviewSkillIds: string[];
  gitlabServers: GitLabServerConfig[];
}

export interface ReviewOAuthCredential {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  account?: string;
  scope?: string;
  clientId?: string;
  authMethod?: 'oauth' | 'pat';
  needsReauth?: boolean;
}

const DEFAULT_SETTINGS: CodeReviewSettings = {
  diffLayout: 'unified',
  showPrivateNotes: true,
  reviewModel: null,
  reviewSkillIds: [],
  gitlabServers: [{ id: 'gitlab.com', baseUrl: 'https://gitlab.com', label: 'gitlab.com' }]
};

const GITHUB_SECRET_KEY = 'github:oauth';
const gitlabSecretKey = (serverId: string) => `gitlab:${serverId}:oauth`;

function parseScopes(raw: unknown): Set<string> {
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

function hasGitLabApiReadScope(raw: string | undefined): boolean {
  const scopes = parseScopes(raw);

  return scopes.has('api') || scopes.has('read_api');
}

function hasGitLabFullApiScope(raw: string | undefined): boolean {
  return parseScopes(raw).has('api');
}

function parseCredential(raw: string | undefined): ReviewOAuthCredential | null {
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<ReviewOAuthCredential>;
    if (typeof parsed.accessToken === 'string' && parsed.accessToken) {
      return parsed as ReviewOAuthCredential;
    }
  } catch {
    return null;
  }

  return null;
}

function toAuthStatus(credential: ReviewOAuthCredential | null): AuthStatus {
  return {
    isConnected: Boolean(credential && !credential.needsReauth),
    account: credential?.account,
    needsReauth: credential?.needsReauth
  };
}

export class ReviewAuthManager {
  private activeFlows = new Map<string, AbortController>();
  private inflightRefreshes = new Map<string, Promise<string>>();
  /** Sign-ins that are not yet waiting on the user: asking the server how to begin, or checking a token. */
  private pendingSignIns = 0;
  private isDisposed = false;

  constructor(
    private context: Pick<FeatureContext, 'settings' | 'secrets' | 'openExternal' | 'push'>,
    private fetchFn: typeof fetch = fetch
  ) {}

  readSettings(): CodeReviewSettings {
    const stored = this.context.settings.read<CodeReviewSettings>(DEFAULT_SETTINGS);
    const hasCloud = stored.gitlabServers?.some((server) => server.id === 'gitlab.com');
    const servers = hasCloud ? stored.gitlabServers : [DEFAULT_SETTINGS.gitlabServers[0], ...(stored.gitlabServers ?? [])];

    return {
      diffLayout: stored.diffLayout === 'split' ? 'split' : 'unified',
      showPrivateNotes: stored.showPrivateNotes !== false,
      reviewModel: typeof stored.reviewModel === 'string' ? stored.reviewModel : null,
      reviewSkillIds: Array.isArray(stored.reviewSkillIds) ? stored.reviewSkillIds.filter((id): id is string => typeof id === 'string') : [],
      gitlabServers: servers
    };
  }

  writeSettings(next: CodeReviewSettings): void {
    this.context.settings.write(next);
  }

  getConfigView(): CodeReviewConfigView {
    const current = this.readSettings();
    const githubCred = this.getGitHubCredential();

    return {
      diffLayout: current.diffLayout,
      showPrivateNotes: current.showPrivateNotes,
      reviewModel: current.reviewModel,
      reviewSkillIds: current.reviewSkillIds,
      githubAuth: toAuthStatus(githubCred),
      gitlabServers: current.gitlabServers.map((server) => this.toGitLabServerView(server)),
      gitlabRedirectUri: GITLAB_REDIRECT_URI,
      isKeychainAvailable: true
    };
  }

  setPreferences(patch: { diffLayout?: DiffLayout; showPrivateNotes?: boolean; reviewModel?: string | null; reviewSkillIds?: string[] }): CodeReviewConfigView {
    const current = this.readSettings();
    this.writeSettings({
      ...current,
      ...(patch.diffLayout !== undefined ? { diffLayout: patch.diffLayout } : {}),
      ...(patch.showPrivateNotes !== undefined ? { showPrivateNotes: patch.showPrivateNotes } : {}),
      ...(patch.reviewModel !== undefined ? { reviewModel: patch.reviewModel } : {}),
      ...(patch.reviewSkillIds !== undefined ? { reviewSkillIds: patch.reviewSkillIds } : {})
    });

    return this.getConfigView();
  }

  getGitHubCredential(): ReviewOAuthCredential | null {
    return parseCredential(this.context.secrets.get(GITHUB_SECRET_KEY));
  }

  getGitLabCredential(serverId: string): ReviewOAuthCredential | null {
    return parseCredential(this.context.secrets.get(gitlabSecretKey(serverId)));
  }

  getGitLabServer(serverId: string): GitLabServerConfig | undefined {
    return this.readSettings().gitlabServers.find((server) => server.id === serverId);
  }

  findGitLabServerByHost(host: string): GitLabServerConfig | undefined {
    const target = normalizeHost(host);

    return this.readSettings().gitlabServers.find((server) => normalizeHost(server.baseUrl) === target);
  }

  saveGitLabServer(input: { id?: string; baseUrl: string; label?: string; clientId?: string }): GitLabServerView[] {
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    if (!isSafeAuthUrl(baseUrl)) {
      throw new Error('GitLab server URL must use HTTPS (or localhost for local development).');
    }

    const host = normalizeHost(baseUrl);
    const id = input.id?.trim() || host;
    const label = input.label?.trim() || host;

    const current = this.readSettings();
    const existingIndex = current.gitlabServers.findIndex((server) => server.id === id);
    const existing = existingIndex >= 0 ? current.gitlabServers[existingIndex] : undefined;
    const explicitClientId = input.clientId !== undefined ? input.clientId.trim() || undefined : undefined;
    const preservedClientId = existing && existing.baseUrl === baseUrl ? existing.clientId : undefined;
    const clientId = input.clientId !== undefined ? explicitClientId : preservedClientId;
    const entry: GitLabServerConfig = { id, baseUrl, label, ...(clientId ? { clientId } : {}) };
    const nextServers =
      existingIndex >= 0 ? current.gitlabServers.map((server, index) => (index === existingIndex ? entry : server)) : [...current.gitlabServers, entry];

    this.writeSettings({ ...current, gitlabServers: nextServers });

    return nextServers.map((server) => this.toGitLabServerView(server));
  }

  removeGitLabServer(serverId: string): GitLabServerView[] {
    if (serverId === 'gitlab.com') {
      throw new Error('The default gitlab.com server cannot be removed.');
    }

    const current = this.readSettings();
    const nextServers = current.gitlabServers.filter((server) => server.id !== serverId);
    this.context.secrets.remove(gitlabSecretKey(serverId));
    this.writeSettings({ ...current, gitlabServers: nextServers });

    return nextServers.map((server) => this.toGitLabServerView(server));
  }

  /** Whether a sign-in is under way, or a token is being renewed: closing would lose it. */
  isBusy(): boolean {
    return this.activeFlows.size > 0 || this.pendingSignIns > 0 || this.inflightRefreshes.size > 0;
  }

  private async whileSigningIn<Result>(work: () => Promise<Result>): Promise<Result> {
    this.assertOpen();
    this.pendingSignIns++;
    try {
      return await work();
    } finally {
      this.pendingSignIns--;
    }
  }

  private assertOpen(): void {
    if (this.isDisposed) {
      throw new Error('Code review has closed.');
    }
  }

  /** Starts GitHub OAuth 2.0 Device Authorization Grant (RFC 8628). */
  startGitHubSignIn(): Promise<AuthFlowStart> {
    return this.whileSigningIn(() => this.beginGitHubSignIn());
  }

  private async beginGitHubSignIn(): Promise<AuthFlowStart> {
    const clientId = DEFAULT_GITHUB_CLIENT_ID;
    const flowConfig: DeviceCodeFlowConfig = {
      deviceAuthorizationUrl: 'https://github.com/login/device/code',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      clientId,
      scope: 'repo read:user',
      headers: () => ({ Accept: 'application/json' }),
      resolveAccount: async (accessToken, fetchFn, signal) => this.fetchGitHubAccount(accessToken, fetchFn, signal)
    };

    const deviceAuth = await startDeviceAuth(flowConfig, this.fetchFn);
    this.assertOpen();
    const flowId = `gh-auth-${randomUUID()}`;
    const controller = new AbortController();
    this.activeFlows.set(flowId, controller);

    const openUrl = deviceAuth.verificationUriComplete ?? deviceAuth.verificationUri;
    this.context.openExternal(openUrl);

    void pollDeviceToken(flowConfig, deviceAuth, { fetch: this.fetchFn, signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) {
          return;
        }

        this.saveCredential(GITHUB_SECRET_KEY, result, clientId);
        this.context.push(codeReviewContract, 'authState', {
          provider: 'github',
          status: toAuthStatus(this.getGitHubCredential())
        });
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          this.context.push(codeReviewContract, 'authState', {
            provider: 'github',
            status: toAuthStatus(this.getGitHubCredential()),
            error: e instanceof Error ? e.message : String(e)
          });
        }
      })
      .finally(() => {
        this.activeFlows.delete(flowId);
      });

    return {
      flowId,
      kind: 'device',
      userCode: deviceAuth.userCode,
      verificationUri: deviceAuth.verificationUri,
      expiresAt: deviceAuth.expiresAt
    };
  }

  /** Signs in to GitHub using a Personal Access Token (PAT) verified against `/user`. */
  signInGitHubWithToken(rawToken: string): Promise<AuthStatus> {
    return this.whileSigningIn(() => this.checkGitHubToken(rawToken));
  }

  private async checkGitHubToken(rawToken: string): Promise<AuthStatus> {
    const token = rawToken.trim();
    if (!token) {
      throw new Error('Enter a GitHub Personal Access Token.');
    }

    const account = await this.verifyGitHubToken(token);
    this.assertOpen();
    this.savePatCredential(GITHUB_SECRET_KEY, token, account);
    const status = toAuthStatus(this.getGitHubCredential());
    this.context.push(codeReviewContract, 'authState', { provider: 'github', status });

    return status;
  }

  /** Starts GitLab OAuth 2.0 Authorization Code + PKCE flow over local loopback callback. */
  startGitLabSignIn(serverId: string): Promise<AuthFlowStart> {
    return this.whileSigningIn(() => this.beginGitLabSignIn(serverId));
  }

  private async beginGitLabSignIn(serverId: string): Promise<AuthFlowStart> {
    const server = this.getGitLabServer(serverId);
    if (!server) {
      throw new Error(`Unknown GitLab server: ${serverId}`);
    }

    let clientId = this.effectiveGitLabClientId(server);
    if (!clientId) {
      const registration = await this.registerGitLabDynamicClient(server);
      if (registration.clientId === null) {
        return {
          flowId: '',
          kind: 'pat_required',
          reason: registration.reason
        };
      }

      clientId = registration.clientId;
    }

    const flowConfig: PkceFlowConfig = {
      authorizeUrl: `${server.baseUrl}/oauth/authorize`,
      tokenUrl: `${server.baseUrl}/oauth/token`,
      clientId,
      scope: 'api read_user',
      encoding: 'form',
      callbackPath: GITLAB_CALLBACK_PATH,
      extraAuthorizeParams: { response_type: 'code' }
    };

    const pkce = generatePkcePair();
    const state = randomBytes(16).toString('base64url');
    const flowId = `gl-auth-${randomUUID()}`;
    const controller = new AbortController();

    // The port is one for the whole machine, so this fails while another sign-in holds it.
    const listener = await listenForPkceCallback({
      port: GITLAB_LOOPBACK_PORT,
      callbackPath: GITLAB_CALLBACK_PATH,
      expectedState: state
    });
    if (this.isDisposed) {
      listener.close();
      this.assertOpen();
    }

    this.activeFlows.set(flowId, controller);
    controller.signal.addEventListener('abort', () => listener.close(), { once: true });

    const authorizeUrl = buildPkceAuthorizeUrl(flowConfig, listener.callbackUrl, pkce.challenge, state);
    this.context.openExternal(authorizeUrl);

    void this.finishGitLabSignIn({ server, clientId, flowConfig, verifier: pkce.verifier, listener, controller }).finally(() => {
      listener.close();
      this.activeFlows.delete(flowId);
    });

    return { flowId, kind: 'pkce', verificationUri: authorizeUrl };
  }

  /** Waits for the browser to come back from GitLab, then saves what it grants and tells the window how it went. */
  private async finishGitLabSignIn(flow: {
    server: GitLabServerConfig;
    clientId: string;
    flowConfig: PkceFlowConfig;
    verifier: string;
    listener: Awaited<ReturnType<typeof listenForPkceCallback>>;
    controller: AbortController;
  }): Promise<void> {
    const { server, clientId, flowConfig, verifier, listener, controller } = flow;
    try {
      const code = await listener.result;
      const result = await exchangePkceCode(flowConfig, code, verifier, {
        callbackUrl: listener.callbackUrl,
        fetchFn: this.fetchFn,
        signal: controller.signal
      });
      if (result.scope && !hasGitLabApiReadScope(result.scope)) {
        throw new Error(
          `${server.label} granted insufficient OAuth scopes (${result.scope}). Sign in with a Personal Access Token or an OAuth app that grants api access.`
        );
      }

      const account = await this.fetchGitLabAccount(server.baseUrl, result.accessToken, controller.signal);
      if (controller.signal.aborted) {
        return;
      }

      this.saveCredential(gitlabSecretKey(server.id), { ...result, account }, clientId);
      this.context.push(codeReviewContract, 'authState', {
        provider: 'gitlab',
        serverId: server.id,
        status: toAuthStatus(this.getGitLabCredential(server.id))
      });
    } catch (e) {
      if (!controller.signal.aborted) {
        this.context.push(codeReviewContract, 'authState', {
          provider: 'gitlab',
          serverId: server.id,
          status: toAuthStatus(this.getGitLabCredential(server.id)),
          error: e instanceof Error ? e.message : String(e)
        });
      }
    }
  }

  /** Signs in to a GitLab server using a Personal Access Token (PAT) verified against `/api/v4/user`. */
  signInGitLabWithToken(serverId: string, rawToken: string): Promise<GitLabServerView[]> {
    return this.whileSigningIn(() => this.checkGitLabToken(serverId, rawToken));
  }

  private async checkGitLabToken(serverId: string, rawToken: string): Promise<GitLabServerView[]> {
    const server = this.getGitLabServer(serverId);
    if (!server) {
      throw new Error(`Unknown GitLab server: ${serverId}`);
    }

    const token = rawToken.trim();
    if (!token) {
      throw new Error(`Enter a Personal Access Token for ${server.label}.`);
    }

    const account = await this.verifyGitLabToken(server.baseUrl, token);
    this.assertOpen();
    this.savePatCredential(gitlabSecretKey(server.id), token, account);
    this.context.push(codeReviewContract, 'authState', {
      provider: 'gitlab',
      serverId: server.id,
      status: toAuthStatus(this.getGitLabCredential(server.id))
    });

    return this.readSettings().gitlabServers.map((entry) => this.toGitLabServerView(entry));
  }

  cancelSignIn(flowId: string): void {
    const controller = this.activeFlows.get(flowId);
    if (controller) {
      controller.abort();
      this.activeFlows.delete(flowId);
    }
  }

  signOutGitHub(): AuthStatus {
    this.context.secrets.remove(GITHUB_SECRET_KEY);
    const status = toAuthStatus(null);
    this.context.push(codeReviewContract, 'authState', { provider: 'github', status });

    return status;
  }

  signOutGitLab(serverId: string): GitLabServerView[] {
    this.context.secrets.remove(gitlabSecretKey(serverId));
    const current = this.readSettings();
    const server = current.gitlabServers.find((entry) => entry.id === serverId);
    if (server) {
      this.context.push(codeReviewContract, 'authState', {
        provider: 'gitlab',
        serverId,
        status: toAuthStatus(null)
      });
    }

    return current.gitlabServers.map((entry) => this.toGitLabServerView(entry));
  }

  /** Returns a valid GitHub access token, refreshing automatically if expiring. */
  async requireGitHubToken(): Promise<string> {
    const credential = this.getGitHubCredential();
    if (!credential || credential.needsReauth) {
      throw new Error('Sign in to GitHub first.');
    }

    if (credential.expiresAt && credential.refreshToken && Date.now() >= credential.expiresAt - 60_000) {
      return this.refreshCoalesced(GITHUB_SECRET_KEY, async () => {
        const clientId = credential.clientId || DEFAULT_GITHUB_CLIENT_ID;
        const refreshed = await refreshAccessToken(
          {
            deviceAuthorizationUrl: 'https://github.com/login/device/code',
            tokenUrl: 'https://github.com/login/oauth/access_token',
            clientId,
            headers: () => ({ Accept: 'application/json' })
          },
          credential.refreshToken!,
          this.fetchFn
        );
        this.saveCredential(GITHUB_SECRET_KEY, { ...refreshed, account: refreshed.account ?? credential.account }, clientId);

        return refreshed.accessToken;
      });
    }

    return credential.accessToken;
  }

  /** Returns a valid GitLab access token, automatically rotating the 2-hour OAuth token before expiry. */
  async requireGitLabToken(serverId: string): Promise<string> {
    const server = this.getGitLabServer(serverId);
    if (!server) {
      throw new Error(`Unknown GitLab server: ${serverId}`);
    }

    const secretKey = gitlabSecretKey(serverId);
    const credential = this.getGitLabCredential(serverId);
    if (!credential || credential.needsReauth) {
      throw new Error(`Sign in to ${server.label} first.`);
    }

    if (credential.expiresAt && credential.refreshToken && Date.now() >= credential.expiresAt - 60_000) {
      return this.refreshCoalesced(secretKey, async () => {
        const clientId = credential.clientId || this.effectiveGitLabClientId(server);
        if (!clientId) {
          throw new Error(`OAuth registration for ${server.label} is missing. Sign in again.`);
        }

        const refreshed = await refreshAccessToken(
          {
            deviceAuthorizationUrl: `${server.baseUrl}/oauth/authorize`,
            tokenUrl: `${server.baseUrl}/oauth/token`,
            clientId,
            encoding: 'form'
          },
          credential.refreshToken!,
          this.fetchFn
        );
        this.saveCredential(secretKey, { ...refreshed, account: refreshed.account ?? credential.account }, clientId);

        return refreshed.accessToken;
      });
    }

    return credential.accessToken;
  }

  markNeedsReauth(provider: 'github' | 'gitlab', serverId?: string): void {
    const key = provider === 'github' ? GITHUB_SECRET_KEY : gitlabSecretKey(serverId ?? 'gitlab.com');
    const existing = parseCredential(this.context.secrets.get(key));
    if (!existing) {
      return;
    }

    this.context.secrets.set(key, JSON.stringify({ ...existing, needsReauth: true }));
    this.context.push(codeReviewContract, 'authState', {
      provider,
      serverId,
      status: toAuthStatus({ ...existing, needsReauth: true })
    });
  }

  /**
   * Gives up every sign-in. A renewal under way is waited for: GitLab replaces the refresh token with each one, so dropping the answer
   * would sign the user out.
   */
  async dispose(): Promise<void> {
    this.isDisposed = true;
    for (const controller of this.activeFlows.values()) {
      controller.abort();
    }

    this.activeFlows.clear();
    await settleWithin([...this.inflightRefreshes.values()]);
  }

  private async refreshCoalesced(secretKey: string, run: () => Promise<string>): Promise<string> {
    const existing = this.inflightRefreshes.get(secretKey);
    if (existing) {
      return existing;
    }

    const promise = (async () => {
      try {
        return await run();
      } catch (e) {
        if (e instanceof DeviceAuthError && e.invalidGrant) {
          if (secretKey === GITHUB_SECRET_KEY) {
            this.markNeedsReauth('github');
          } else {
            const serverId = secretKey.replace(/^gitlab:/, '').replace(/:oauth$/, '');
            this.markNeedsReauth('gitlab', serverId);
          }
        }

        throw e;
      } finally {
        this.inflightRefreshes.delete(secretKey);
      }
    })();

    this.inflightRefreshes.set(secretKey, promise);

    return promise;
  }

  private saveCredential(key: string, result: OAuthTokenResult, clientId: string): void {
    const credential: ReviewOAuthCredential = {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      expiresAt: result.expiresAt,
      account: result.account,
      scope: result.scope,
      clientId,
      authMethod: 'oauth',
      needsReauth: false
    };
    this.context.secrets.set(key, JSON.stringify(credential));
  }

  private savePatCredential(key: string, accessToken: string, account?: string): void {
    const credential: ReviewOAuthCredential = {
      accessToken,
      account,
      authMethod: 'pat',
      needsReauth: false
    };
    this.context.secrets.set(key, JSON.stringify(credential));
  }

  private effectiveGitLabClientId(server: GitLabServerConfig): string {
    return server.clientId || (server.id === 'gitlab.com' ? DEFAULT_GITLAB_CLIENT_ID : '');
  }

  private toGitLabServerView(server: GitLabServerConfig): GitLabServerView {
    return {
      id: server.id,
      baseUrl: server.baseUrl,
      label: server.label,
      ...(server.id !== 'gitlab.com' && server.clientId ? { clientId: server.clientId } : {}),
      auth: toAuthStatus(this.getGitLabCredential(server.id))
    };
  }

  /** Attempts RFC 7591 Dynamic Client Registration for a self-hosted GitLab server and caches the issued client_id. */
  private async registerGitLabDynamicClient(server: GitLabServerConfig): Promise<{ clientId: string } | { clientId: null; reason: string }> {
    const unavailableReason = `${server.label} does not allow automatic OAuth registration. Sign in with a Personal Access Token instead.`;
    const registrationEndpoint = await this.discoverGitLabRegistrationEndpoint(server.baseUrl);
    if (!registrationEndpoint) {
      return { clientId: null, reason: unavailableReason };
    }

    try {
      const response = await this.fetchFn(registrationEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          client_name: theme.brand.appName,
          redirect_uris: [GITLAB_REDIRECT_URI],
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

      const json = (await response.json()) as { client_id?: unknown; scope?: unknown };
      const clientId = typeof json.client_id === 'string' && json.client_id.trim() ? json.client_id.trim() : null;
      if (!clientId) {
        return { clientId: null, reason: unavailableReason };
      }

      if (typeof json.scope === 'string' && json.scope.trim() && !hasGitLabFullApiScope(json.scope)) {
        return {
          clientId: null,
          reason: `${server.label} did not grant the required api scope for automatic OAuth (granted: ${json.scope.trim()}). Sign in with a Personal Access Token or a manual OAuth app instead.`
        };
      }

      const current = this.readSettings();
      const nextServers = current.gitlabServers.map((entry) => (entry.id === server.id ? { ...entry, clientId } : entry));
      this.writeSettings({ ...current, gitlabServers: nextServers });

      return { clientId };
    } catch {
      return { clientId: null, reason: unavailableReason };
    }
  }

  private async discoverGitLabRegistrationEndpoint(baseUrl: string): Promise<string | null> {
    const serverOrigin = new URL(baseUrl).origin;
    const discoveryUrls = [`${baseUrl}/.well-known/oauth-authorization-server`, `${baseUrl}/.well-known/openid-configuration`];

    for (const discoveryUrl of discoveryUrls) {
      try {
        const response = await this.fetchFn(discoveryUrl, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(10_000)
        });
        if (!response.ok) {
          continue;
        }

        const json = (await response.json()) as { registration_endpoint?: unknown };
        if (typeof json.registration_endpoint === 'string' && isSafeAuthUrl(json.registration_endpoint)) {
          if (new URL(json.registration_endpoint).origin === serverOrigin) {
            return json.registration_endpoint;
          }
        }
      } catch {
        // Try next discovery document
      }
    }

    return `${baseUrl}/oauth/register`;
  }

  private async verifyGitHubToken(token: string): Promise<string | undefined> {
    const response = await this.fetchFn('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'mempengy-work' },
      signal: AbortSignal.timeout(15_000)
    });
    if (!response.ok) {
      throw new Error(
        response.status === 401 || response.status === 403 ? 'GitHub rejected this Personal Access Token.' : `GitHub returned ${response.status}.`
      );
    }

    const json = (await response.json()) as { login?: string };

    return json.login ? `@${json.login}` : undefined;
  }

  private async verifyGitLabToken(baseUrl: string, token: string): Promise<string | undefined> {
    const response = await this.fetchFn(`${baseUrl}/api/v4/user`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000)
    });
    if (!response.ok) {
      throw new Error(
        response.status === 401 || response.status === 403 ? 'GitLab rejected this Personal Access Token.' : `GitLab returned ${response.status}.`
      );
    }

    const grantedScopes = response.headers.get('x-oauth-scopes');
    if (grantedScopes && !hasGitLabApiReadScope(grantedScopes)) {
      throw new Error(`This token is missing required API scopes (granted: ${grantedScopes}). Create a token with api and read_user scopes.`);
    }

    const json = (await response.json()) as { username?: string };

    return json.username ? `@${json.username}` : undefined;
  }

  private async fetchGitHubAccount(accessToken: string, fetchFn: typeof fetch, signal?: AbortSignal): Promise<string | undefined> {
    try {
      const response = await fetchFn('https://api.github.com/user', {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/vnd.github+json', 'User-Agent': 'mempengy-work' },
        signal
      });
      if (!response.ok) {
        return undefined;
      }

      const json = (await response.json()) as { login?: string };

      return json.login ? `@${json.login}` : undefined;
    } catch {
      return undefined;
    }
  }

  private async fetchGitLabAccount(baseUrl: string, accessToken: string, signal?: AbortSignal): Promise<string | undefined> {
    try {
      const response = await this.fetchFn(`${baseUrl}/api/v4/user`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
        signal
      });
      if (!response.ok) {
        return undefined;
      }

      const json = (await response.json()) as { username?: string };

      return json.username ? `@${json.username}` : undefined;
    } catch {
      return undefined;
    }
  }
}
