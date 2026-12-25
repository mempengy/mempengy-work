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
} from '../../../src/feature-api/main';
import { normalizeBaseUrl, normalizeHost } from '../common/remote-url';
import type { AuthFlowStart, AuthStatus, CodeReviewConfigView, DiffLayout, GitLabServerView } from '../common/types';
import { codeReviewContract } from '../shared';

export const GITLAB_LOOPBACK_PORT = 43821;
export const GITLAB_CALLBACK_PATH = '/callback';
export const GITLAB_REDIRECT_URI = `http://127.0.0.1:${GITLAB_LOOPBACK_PORT}${GITLAB_CALLBACK_PATH}`;

const DEFAULT_GITHUB_CLIENT_ID = process.env.MEMPENGY_GITHUB_OAUTH_CLIENT_ID ?? '';
const DEFAULT_GITLAB_CLIENT_ID = process.env.MEMPENGY_GITLAB_OAUTH_CLIENT_ID ?? '';

export interface GitLabServerConfig {
  id: string;
  baseUrl: string;
  label: string;
  clientId?: string;
}

export interface CodeReviewSettings {
  diffLayout: DiffLayout;
  showPrivateNotes: boolean;
  reviewModel: string | null;
  reviewSkillIds: string[];
  githubClientId?: string;
  gitlabServers: GitLabServerConfig[];
}

export interface ReviewOAuthCredential {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  account?: string;
  scope?: string;
  clientId?: string;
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

function toAuthStatus(credential: ReviewOAuthCredential | null, hasClientId: boolean): AuthStatus {
  return {
    isConnected: Boolean(credential && !credential.needsReauth),
    account: credential?.account,
    needsReauth: credential?.needsReauth,
    clientIdConfigured: hasClientId
  };
}

export class ReviewAuthManager {
  private activeFlows = new Map<string, AbortController>();
  private inflightRefreshes = new Map<string, Promise<string>>();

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
      githubClientId: typeof stored.githubClientId === 'string' && stored.githubClientId.trim() ? stored.githubClientId.trim() : undefined,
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
      githubClientId: current.githubClientId,
      githubAuth: toAuthStatus(githubCred, Boolean(this.effectiveGitHubClientId(current))),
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
    const clientId = input.clientId?.trim() || undefined;

    const current = this.readSettings();
    const existingIndex = current.gitlabServers.findIndex((server) => server.id === id);
    const entry: GitLabServerConfig = { id, baseUrl, label, clientId };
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

  /** Starts GitHub OAuth 2.0 Device Authorization Grant (RFC 8628). */
  async startGitHubSignIn(input?: { clientId?: string }): Promise<AuthFlowStart> {
    const current = this.readSettings();
    const trimmedClientId = input?.clientId?.trim();
    if (trimmedClientId && trimmedClientId !== current.githubClientId) {
      this.writeSettings({ ...current, githubClientId: trimmedClientId });
    }

    const clientId = trimmedClientId || this.effectiveGitHubClientId(current);
    if (!clientId) {
      throw new Error('Enter your GitHub OAuth App Client ID to sign in.');
    }

    const flowConfig: DeviceCodeFlowConfig = {
      deviceAuthorizationUrl: 'https://github.com/login/device/code',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      clientId,
      scope: 'repo read:user',
      headers: () => ({ Accept: 'application/json' }),
      resolveAccount: async (accessToken, fetchFn, signal) => this.fetchGitHubAccount(accessToken, fetchFn, signal)
    };

    const deviceAuth = await startDeviceAuth(flowConfig, this.fetchFn);
    const flowId = `gh-auth-${randomUUID()}`;
    const controller = new AbortController();
    this.activeFlows.set(flowId, controller);

    const openUrl = deviceAuth.verificationUriComplete ?? deviceAuth.verificationUri;
    this.context.openExternal(openUrl);

    void pollDeviceToken(flowConfig, deviceAuth, { fetch: this.fetchFn, signal: controller.signal })
      .then((result) => {
        this.saveCredential(GITHUB_SECRET_KEY, result, clientId);
        this.context.push(codeReviewContract, 'authState', {
          provider: 'github',
          status: toAuthStatus(this.getGitHubCredential(), true)
        });
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          this.context.push(codeReviewContract, 'authState', {
            provider: 'github',
            status: toAuthStatus(this.getGitHubCredential(), true),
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

  /** Starts GitLab OAuth 2.0 Authorization Code + PKCE flow over local loopback callback. */
  async startGitLabSignIn(serverId: string): Promise<AuthFlowStart> {
    const server = this.getGitLabServer(serverId);
    if (!server) {
      throw new Error(`Unknown GitLab server: ${serverId}`);
    }

    const clientId = this.effectiveGitLabClientId(server);
    if (!clientId) {
      throw new Error(`Add an OAuth Application ID for ${server.label} before signing in.`);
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
    this.activeFlows.set(flowId, controller);

    const listener = await listenForPkceCallback({
      port: GITLAB_LOOPBACK_PORT,
      callbackPath: GITLAB_CALLBACK_PATH,
      expectedState: state
    });
    controller.signal.addEventListener('abort', () => listener.close(), { once: true });

    const authorizeUrl = buildPkceAuthorizeUrl(flowConfig, listener.callbackUrl, pkce.challenge, state);
    this.context.openExternal(authorizeUrl);

    void listener.result
      .then(async (code) => {
        const result = await exchangePkceCode(flowConfig, code, pkce.verifier, {
          callbackUrl: listener.callbackUrl,
          fetchFn: this.fetchFn,
          signal: controller.signal
        });
        const account = await this.fetchGitLabAccount(server.baseUrl, result.accessToken, controller.signal);
        this.saveCredential(gitlabSecretKey(server.id), { ...result, account }, clientId);
        this.context.push(codeReviewContract, 'authState', {
          provider: 'gitlab',
          serverId: server.id,
          status: toAuthStatus(this.getGitLabCredential(server.id), true)
        });
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          this.context.push(codeReviewContract, 'authState', {
            provider: 'gitlab',
            serverId: server.id,
            status: toAuthStatus(this.getGitLabCredential(server.id), true),
            error: e instanceof Error ? e.message : String(e)
          });
        }
      })
      .finally(() => {
        listener.close();
        this.activeFlows.delete(flowId);
      });

    return { flowId, kind: 'pkce', verificationUri: authorizeUrl };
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
    const status = toAuthStatus(null, Boolean(this.effectiveGitHubClientId(this.readSettings())));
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
        status: toAuthStatus(null, Boolean(this.effectiveGitLabClientId(server)))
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
        const clientId = credential.clientId || this.effectiveGitHubClientId(this.readSettings());
        if (!clientId) {
          throw new Error('GitHub OAuth Client ID is missing. Sign in again.');
        }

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
          throw new Error(`OAuth Application ID for ${server.label} is missing. Sign in again.`);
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
      status: toAuthStatus({ ...existing, needsReauth: true }, true)
    });
  }

  dispose(): void {
    for (const controller of this.activeFlows.values()) {
      controller.abort();
    }

    this.activeFlows.clear();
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
      needsReauth: false
    };
    this.context.secrets.set(key, JSON.stringify(credential));
  }

  private effectiveGitHubClientId(settings: CodeReviewSettings): string {
    return settings.githubClientId || DEFAULT_GITHUB_CLIENT_ID;
  }

  private effectiveGitLabClientId(server: GitLabServerConfig): string {
    return server.clientId || (server.id === 'gitlab.com' ? DEFAULT_GITLAB_CLIENT_ID : '');
  }

  private toGitLabServerView(server: GitLabServerConfig): GitLabServerView {
    return {
      id: server.id,
      baseUrl: server.baseUrl,
      label: server.label,
      clientId: server.clientId,
      auth: toAuthStatus(this.getGitLabCredential(server.id), Boolean(this.effectiveGitLabClientId(server)))
    };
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
