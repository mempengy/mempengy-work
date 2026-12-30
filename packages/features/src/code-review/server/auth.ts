import type { FeatureContext, FeatureGitAuth, GitCredential } from '@mempengy/feature-api/main';
import { isSafeAuthUrl } from '@mempengy/feature-api/main';
import { normalizeBaseUrl, normalizeHost } from '@mempengy/shared/features/code-review/common/remote-url';
import type { AuthStatus, CodeReviewConfigView, DiffLayout, GitLabServerView } from '@mempengy/shared/features/code-review/common/types';

export const GITLAB_LOOPBACK_PORT = 43821;
export const GITLAB_CALLBACK_PATH = '/callback';
export const GITLAB_REDIRECT_URI = `http://127.0.0.1:${GITLAB_LOOPBACK_PORT}${GITLAB_CALLBACK_PATH}`;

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
  gitlabServers: GitLabServerConfig[];
}

const DEFAULT_SETTINGS: CodeReviewSettings = {
  diffLayout: 'unified',
  showPrivateNotes: true,
  reviewModel: null,
  reviewSkillIds: [],
  gitlabServers: [{ id: 'gitlab.com', baseUrl: 'https://gitlab.com', label: 'gitlab.com' }]
};

function toAuthStatus(credential: GitCredential | undefined): AuthStatus {
  if (!credential) {
    return { isConnected: false };
  }

  return {
    isConnected: !credential.needsSignIn,
    account: credential.account || credential.label || undefined,
    needsReauth: credential.needsSignIn || undefined
  };
}

/**
 * Thin code-review preferences + Git auth adapter over Core's unified `FeatureContext.gitAuth`.
 * All OAuth flows, token refresh, verification, and encrypted credential storage live in Core (`packages/core/src/git-auth/`).
 */
export class ReviewAuthManager {
  private readonly gitAuth: FeatureGitAuth | undefined;

  constructor(private readonly context: Pick<FeatureContext, 'settings' | 'gitAuth'>) {
    this.gitAuth = context.gitAuth;
  }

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

  async getConfigView(): Promise<CodeReviewConfigView> {
    const current = this.readSettings();
    const credentials = (await this.gitAuth?.list()) ?? [];
    const githubCred =
      credentials.find((credential) => credential.kind === 'github' && !credential.needsSignIn) ??
      credentials.find((credential) => credential.kind === 'github');
    const gitlabCreds = credentials.filter((credential) => credential.kind === 'gitlab');

    const serversByHost = new Map<string, GitLabServerView>();
    for (const server of current.gitlabServers) {
      const host = normalizeHost(server.baseUrl);
      const matched =
        gitlabCreds.find((credential) => credential.host === host && !credential.needsSignIn) ?? gitlabCreds.find((credential) => credential.host === host);
      serversByHost.set(host, {
        id: server.id,
        baseUrl: server.baseUrl,
        label: server.label,
        ...(server.id !== 'gitlab.com' && (matched?.clientId || server.clientId) ? { clientId: matched?.clientId || server.clientId } : {}),
        auth: toAuthStatus(matched)
      });
    }

    for (const credential of gitlabCreds) {
      if (serversByHost.has(credential.host)) {
        continue;
      }

      const baseUrl = credential.baseUrl || `https://${credential.host}`;
      serversByHost.set(credential.host, {
        id: credential.host,
        baseUrl,
        label: credential.label || credential.host,
        ...(credential.host !== 'gitlab.com' && credential.clientId ? { clientId: credential.clientId } : {}),
        auth: toAuthStatus(credential)
      });
    }

    return {
      diffLayout: current.diffLayout,
      showPrivateNotes: current.showPrivateNotes,
      reviewModel: current.reviewModel,
      reviewSkillIds: current.reviewSkillIds,
      githubAuth: toAuthStatus(githubCred),
      gitlabServers: [...serversByHost.values()],
      gitlabRedirectUri: GITLAB_REDIRECT_URI,
      isKeychainAvailable: true
    };
  }

  async setPreferences(patch: {
    diffLayout?: DiffLayout;
    showPrivateNotes?: boolean;
    reviewModel?: string | null;
    reviewSkillIds?: string[];
  }): Promise<CodeReviewConfigView> {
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

  getGitLabServer(serverId: string): GitLabServerConfig | undefined {
    const configured = this.readSettings().gitlabServers.find((server) => server.id === serverId);
    if (configured) {
      return configured;
    }

    if (serverId && serverId.includes('.')) {
      const host = normalizeHost(serverId);

      return { id: host, baseUrl: `https://${host}`, label: host };
    }

    return undefined;
  }

  findGitLabServerByHost(host: string): GitLabServerConfig | undefined {
    const target = normalizeHost(host);
    const configured = this.readSettings().gitlabServers.find((server) => normalizeHost(server.baseUrl) === target);
    if (configured) {
      return configured;
    }

    return target ? { id: target, baseUrl: `https://${target}`, label: target } : undefined;
  }

  async saveGitLabServer(input: { id?: string; baseUrl: string; label?: string; clientId?: string }): Promise<GitLabServerView[]> {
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

    return (await this.getConfigView()).gitlabServers;
  }

  async removeGitLabServer(serverId: string): Promise<GitLabServerView[]> {
    if (serverId === 'gitlab.com') {
      throw new Error('The default gitlab.com server cannot be removed.');
    }

    const current = this.readSettings();
    const nextServers = current.gitlabServers.filter((server) => server.id !== serverId);
    this.writeSettings({ ...current, gitlabServers: nextServers });

    return (await this.getConfigView()).gitlabServers;
  }

  async getGitHubCredential(): Promise<GitCredential | undefined> {
    const credentials = (await this.gitAuth?.list()) ?? [];

    return (
      credentials.find((credential) => credential.kind === 'github' && !credential.needsSignIn) ??
      credentials.find((credential) => credential.kind === 'github')
    );
  }

  async getGitLabCredential(serverId: string): Promise<GitCredential | undefined> {
    const server = this.getGitLabServer(serverId);
    const host = server ? normalizeHost(server.baseUrl) : normalizeHost(serverId);
    const credentials = (await this.gitAuth?.list()) ?? [];

    return (
      credentials.find((credential) => credential.kind === 'gitlab' && credential.host === host && !credential.needsSignIn) ??
      credentials.find((credential) => credential.kind === 'gitlab' && credential.host === host)
    );
  }

  /**
   * Returns an authenticated `fetch` for a git host's API (token-backed on Desktop/control, gateway-backed in containers).
   * Throws a sign-in prompt if Git credentials are unavailable.
   */
  fetchFor(host: string, baseFetch?: typeof fetch): typeof fetch {
    const normalized = normalizeHost(host);
    if (!this.gitAuth) {
      const target = normalized === 'github.com' ? 'GitHub' : 'GitLab';
      throw new Error(`Sign in to ${target} in Settings → Connections → Git first.`);
    }

    return this.gitAuth.fetchFor(normalized, baseFetch);
  }

  /**
   * Returns an HTTP Basic auth header for `git fetch` when raw tokens are available (Desktop),
   * or `undefined` in containers where `git` already proxies through the control plane.
   */
  async gitCloneAuthHeader(provider: 'github' | 'gitlab', serverId?: string): Promise<{ origin: string; value: string } | undefined> {
    if (provider === 'github') {
      const resolved = await this.gitAuth?.tokenFor('github.com');
      if (!resolved) {
        return undefined;
      }

      return { origin: 'https://github.com', value: `Basic ${Buffer.from(`x-access-token:${resolved.token}`).toString('base64')}` };
    }

    const server = serverId ? this.getGitLabServer(serverId) : undefined;
    if (!server) {
      return undefined;
    }

    const resolved = await this.gitAuth?.tokenFor(normalizeHost(server.baseUrl));
    if (!resolved) {
      return undefined;
    }

    return { origin: new URL(server.baseUrl).origin, value: `Basic ${Buffer.from(`oauth2:${resolved.token}`).toString('base64')}` };
  }

  /** Returns a valid GitHub access token from Core's unified Git credentials (auto-refreshing OAuth tokens). */
  async requireGitHubToken(): Promise<string> {
    if (!this.gitAuth) {
      throw new Error('Sign in to GitHub in Settings → Connections → Git first.');
    }

    const resolved = await this.gitAuth.tokenFor('github.com');
    if (!resolved) {
      throw new Error('Sign in to GitHub first.');
    }

    return resolved.token;
  }

  /** Returns a valid GitLab access token for `serverId` from Core's unified Git credentials (auto-refreshing OAuth tokens). */
  async requireGitLabToken(serverId: string): Promise<string> {
    if (!this.gitAuth) {
      throw new Error('Sign in to GitLab in Settings → Connections → Git first.');
    }

    const server = this.getGitLabServer(serverId);
    const host = server ? normalizeHost(server.baseUrl) : normalizeHost(serverId);
    const resolved = await this.gitAuth.tokenFor(host);
    if (!resolved) {
      throw new Error(`Sign in to ${server?.label ?? host} first.`);
    }

    return resolved.token;
  }

  async markNeedsReauth(provider: 'github' | 'gitlab', serverId?: string): Promise<void> {
    if (!this.gitAuth) {
      return;
    }

    const credentials = await this.gitAuth.list();
    const targetHost =
      provider === 'github' ? 'github.com' : normalizeHost(this.getGitLabServer(serverId ?? 'gitlab.com')?.baseUrl ?? serverId ?? 'gitlab.com');
    const matched = credentials.find((credential) => credential.kind === provider && credential.host === targetHost && !credential.needsSignIn);
    if (matched) {
      await this.gitAuth.markNeedsSignIn(matched.id);
    }
  }

  isBusy(): boolean {
    return false;
  }

  async dispose(): Promise<void> {
    // OAuth flows and refresh lifecycles are owned by Core's GitAuthService.
  }
}
