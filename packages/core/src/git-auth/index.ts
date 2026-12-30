import { randomBytes, randomUUID } from 'node:crypto';
import type { GitCredentialVerifyResult, GitOAuthFlowEvent, GitOAuthFlowStart, GitOAuthStartRequest, GitRemoteRepo } from '@mempengy/shared/ipc/settings';
import {
  DeviceAuthError,
  isSafeAuthUrl,
  pollDeviceToken,
  refreshAccessToken,
  startDeviceAuth,
  type DeviceCodeFlowConfig,
  type OAuthTokenResult
} from '../agent/providers/auth/device-code';
import { buildPkceAuthorizeUrl, exchangePkceCode, generatePkcePair, listenForPkceCallback, type PkceFlowConfig } from '../agent/providers/auth/pkce';
import type { EgressPolicy } from '../git-egress/egress';
import { normalizeGitBaseUrl, normalizeGitHost, type GitCredential, type GitCredentials, type GitSecret } from '../git-credentials';
import {
  DEFAULT_GITHUB_CLIENT_ID,
  DEFAULT_GITLAB_CLIENT_ID,
  fetchGitHubAccount,
  fetchGitLabAccount,
  GITLAB_CALLBACK_PATH,
  GITLAB_LOOPBACK_PORT,
  GITLAB_REDIRECT_URI,
  hasGitLabApiReadScope,
  listRemoteRepos,
  registerGitLabDynamicClient,
  verifyGitToken
} from './providers';

export { GITLAB_CALLBACK_PATH, GITLAB_LOOPBACK_PORT, GITLAB_REDIRECT_URI };

export interface GitAuthServiceParts {
  credentials: GitCredentials;
  policy: EgressPolicy;
  openExternal: (ownerId: string, url: string) => void;
  pushFlowEvent: (ownerId: string, event: GitOAuthFlowEvent) => void;
  pushChanged: (ownerId: string) => void;
  changed: (ownerId: string) => Promise<void>;
  fetchFn?: typeof fetch;
}

const FIXED_USERNAMES = { github: 'x-access-token', gitlab: 'oauth2' } as const;

/**
 * Unified Git authentication & OAuth coordinator in Core.
 * Owns GitHub Device Flow, GitLab PKCE + Dynamic Client Registration, transparent OAuth token refresh,
 * PAT verification, and repository listing for both Cloud Code sessions and features (via `feature-api`).
 */
export class GitAuthService {
  private readonly activeFlows = new Map<string, AbortController>();
  private readonly inflightRefreshes = new Map<string, Promise<GitSecret | null>>();
  private readonly fetchFn: typeof fetch;
  private isDisposed = false;

  constructor(private readonly parts: GitAuthServiceParts) {
    this.fetchFn = parts.fetchFn ?? fetch;
    this.parts.credentials.setSecretResolver((ownerId, credentialId) => this.resolveSecret(ownerId, credentialId));
  }

  /** Verifies a raw token against its host before saving. */
  async verifyRawToken(kind: GitCredential['kind'], host: string, baseUrl: string | undefined, secret: string): Promise<GitCredentialVerifyResult> {
    const normalizedHost = normalizeGitHost(host);
    const normalizedBase = baseUrl ? normalizeGitBaseUrl(baseUrl, normalizedHost) : '';

    return verifyGitToken(kind, normalizedHost, normalizedBase, secret, this.fetchFn);
  }

  /** Verifies a saved credential against its host and updates its stored account/scopes/needsSignIn metadata. */
  async verifyCredential(ownerId: string, credentialId: string): Promise<GitCredentialVerifyResult> {
    const credential = await this.parts.credentials.get(ownerId, credentialId);
    if (!credential) {
      throw new Error('Credential not found.');
    }

    const secret = await this.resolveSecret(ownerId, credentialId);
    if (!secret) {
      return { isValid: false, error: 'Credential secret could not be read.' };
    }

    const result = await verifyGitToken(credential.kind, credential.host, credential.baseUrl, secret.secret, this.fetchFn);
    if (result.isValid) {
      await this.parts.credentials.update(ownerId, credentialId, {
        ...(result.account ? { account: result.account } : {}),
        ...(result.scopes !== undefined ? { scopes: result.scopes } : {}),
        needsSignIn: false
      });
    } else {
      await this.parts.credentials.markNeedsSignIn(ownerId, credentialId);
    }

    this.parts.pushChanged(ownerId);

    return result;
  }

  /** Returns a fresh secret for a credential, transparently refreshing expiring OAuth access tokens. */
  async resolveSecret(ownerId: string, credentialId: string): Promise<GitSecret | null> {
    const decrypted = await this.parts.credentials.getDecrypted(ownerId, credentialId);
    if (!decrypted) {
      return null;
    }

    const { credential, secret, refreshToken, expiresAt } = decrypted;
    if (credential.authMethod === 'oauth' && refreshToken && expiresAt && Date.now() >= expiresAt - 60_000) {
      const key = `${ownerId}:${credentialId}`;
      const existing = this.inflightRefreshes.get(key);
      if (existing) {
        return existing;
      }

      const promise = this.refreshOAuthSecret(ownerId, credential, refreshToken).finally(() => {
        this.inflightRefreshes.delete(key);
      });
      this.inflightRefreshes.set(key, promise);

      return promise;
    }

    return {
      username: credential.kind === 'password' ? credential.username : FIXED_USERNAMES[credential.kind],
      secret
    };
  }

  /** Finds the best matching credential for a host & path and returns a fresh token. */
  async tokenForHost(ownerId: string, host: string, requestPath = ''): Promise<{ credential: GitCredential; secret: GitSecret } | null> {
    const normalizedHost = normalizeGitHost(host);
    const credential = await this.parts.credentials.find(ownerId, normalizedHost, requestPath);
    if (!credential) {
      return null;
    }

    const secret = await this.resolveSecret(ownerId, credential.id);
    if (!secret) {
      return null;
    }

    return { credential, secret };
  }

  /** Lists repositories accessible to a connected GitHub or GitLab credential. */
  async listRepos(ownerId: string, credentialId: string, query?: string): Promise<GitRemoteRepo[]> {
    const credential = await this.parts.credentials.get(ownerId, credentialId);
    if (!credential) {
      throw new Error('Credential not found.');
    }

    const secret = await this.resolveSecret(ownerId, credentialId);
    if (!secret) {
      throw new Error('Sign in again to list repositories.');
    }

    return listRemoteRepos(credential.kind, credential.host, credential.baseUrl, secret.secret, query, this.fetchFn);
  }

  /** Starts a GitHub Device Flow or GitLab PKCE OAuth sign-in flow. */
  async startOAuth(ownerId: string, request: GitOAuthStartRequest): Promise<GitOAuthFlowStart> {
    if (this.isDisposed) {
      throw new Error('Git authentication service closed.');
    }

    this.assertAllowed(request.kind, request.host);
    if (request.kind === 'github') {
      return this.startGitHubOAuth(ownerId, request);
    }

    return this.startGitLabOAuth(ownerId, request);
  }

  cancelOAuth(flowId: string): void {
    const controller = this.activeFlows.get(flowId);
    if (controller) {
      controller.abort();
      this.activeFlows.delete(flowId);
    }
  }

  async dispose(): Promise<void> {
    this.isDisposed = true;
    for (const controller of this.activeFlows.values()) {
      controller.abort();
    }

    this.activeFlows.clear();
    await Promise.allSettled([...this.inflightRefreshes.values()]);
  }

  private assertAllowed(kind: 'github' | 'gitlab', rawHost?: string): string {
    if (!this.parts.policy.allowUserCredentials) {
      throw new Error('Your administrator has turned off saved git credentials.');
    }

    if (!this.parts.credentials.canStore()) {
      throw new Error('This server has no encryption key set, so it cannot keep a credential safely. Set PENGY_SECRET_KEY.');
    }

    const host = normalizeGitHost(rawHost || (kind === 'github' ? 'github.com' : 'gitlab.com'));
    if (this.parts.policy.allowedHosts.length > 0 && !this.parts.policy.allowedHosts.includes(host)) {
      throw new Error(`Credentials may only be saved for: ${this.parts.policy.allowedHosts.join(', ')}.`);
    }

    return host;
  }

  private async startGitHubOAuth(ownerId: string, request: GitOAuthStartRequest): Promise<GitOAuthFlowStart> {
    const host = normalizeGitHost(request.host || 'github.com');
    const baseUrl = normalizeGitBaseUrl(request.baseUrl, host);
    const clientId = request.clientId?.trim() || DEFAULT_GITHUB_CLIENT_ID;
    const flowConfig: DeviceCodeFlowConfig = {
      deviceAuthorizationUrl: `${baseUrl}/login/device/code`,
      tokenUrl: `${baseUrl}/login/oauth/access_token`,
      clientId,
      scope: 'repo read:user',
      headers: () => ({ Accept: 'application/json' }),
      resolveAccount: async (accessToken, fetchFn, signal) => {
        const info = await fetchGitHubAccount(host, baseUrl, accessToken, fetchFn, signal);

        return info?.account;
      }
    };

    const deviceAuth = await startDeviceAuth(flowConfig, this.fetchFn);
    const flowId = `git-gh-${randomUUID()}`;
    const controller = new AbortController();
    this.activeFlows.set(flowId, controller);

    this.parts.openExternal(ownerId, deviceAuth.verificationUriComplete ?? deviceAuth.verificationUri);

    void pollDeviceToken(flowConfig, deviceAuth, { fetch: this.fetchFn, signal: controller.signal })
      .then(async (result) => {
        if (controller.signal.aborted || this.isDisposed) {
          return;
        }

        const saved = await this.persistOAuthResult(ownerId, {
          kind: 'github',
          host,
          baseUrl: host === 'github.com' ? '' : baseUrl,
          request,
          clientId,
          result
        });
        this.parts.pushFlowEvent(ownerId, { flowId, kind: 'github', host, status: 'completed', credential: saved });
      })
      .catch((error) => {
        if (!controller.signal.aborted && !this.isDisposed) {
          this.parts.pushFlowEvent(ownerId, {
            flowId,
            kind: 'github',
            host,
            status: 'error',
            error: error instanceof Error ? error.message : String(error)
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

  private async startGitLabOAuth(ownerId: string, request: GitOAuthStartRequest): Promise<GitOAuthFlowStart> {
    const host = normalizeGitHost(request.host || 'gitlab.com');
    const baseUrl = normalizeGitBaseUrl(request.baseUrl, host);
    if (!isSafeAuthUrl(baseUrl)) {
      throw new Error('GitLab server URL must use HTTPS (or localhost for local development).');
    }

    const existing = request.credentialId ? await this.parts.credentials.get(ownerId, request.credentialId) : null;
    let clientId = request.clientId?.trim() || existing?.clientId || (host === 'gitlab.com' ? DEFAULT_GITLAB_CLIENT_ID : '');
    const displayLabel = request.label?.trim() || existing?.label || host;

    if (!clientId) {
      const registration = await registerGitLabDynamicClient(baseUrl, displayLabel, GITLAB_REDIRECT_URI, this.fetchFn);
      if (registration.clientId === null) {
        return { flowId: '', kind: 'pat_required', reason: registration.reason };
      }

      clientId = registration.clientId;
    }

    const flowConfig: PkceFlowConfig = {
      authorizeUrl: `${baseUrl}/oauth/authorize`,
      tokenUrl: `${baseUrl}/oauth/token`,
      clientId,
      scope: 'api read_user',
      encoding: 'form',
      callbackPath: GITLAB_CALLBACK_PATH,
      extraAuthorizeParams: { response_type: 'code' }
    };

    const pkce = generatePkcePair();
    const state = randomBytes(16).toString('base64url');
    const flowId = `git-gl-${randomUUID()}`;
    const controller = new AbortController();

    const listener = await listenForPkceCallback({
      port: GITLAB_LOOPBACK_PORT,
      callbackPath: GITLAB_CALLBACK_PATH,
      expectedState: state
    });
    if (this.isDisposed) {
      listener.close();
      throw new Error('Git authentication service closed.');
    }

    this.activeFlows.set(flowId, controller);
    controller.signal.addEventListener('abort', () => listener.close(), { once: true });

    const authorizeUrl = buildPkceAuthorizeUrl(flowConfig, listener.callbackUrl, pkce.challenge, state);
    this.parts.openExternal(ownerId, authorizeUrl);

    void this.finishGitLabOAuth({
      ownerId,
      flowId,
      host,
      baseUrl,
      displayLabel,
      request,
      clientId,
      flowConfig,
      verifier: pkce.verifier,
      listener,
      controller
    }).finally(() => {
      listener.close();
      this.activeFlows.delete(flowId);
    });

    return { flowId, kind: 'pkce', verificationUri: authorizeUrl };
  }

  private async finishGitLabOAuth(flow: {
    ownerId: string;
    flowId: string;
    host: string;
    baseUrl: string;
    displayLabel: string;
    request: GitOAuthStartRequest;
    clientId: string;
    flowConfig: PkceFlowConfig;
    verifier: string;
    listener: Awaited<ReturnType<typeof listenForPkceCallback>>;
    controller: AbortController;
  }): Promise<void> {
    const { ownerId, flowId, host, baseUrl, displayLabel, request, clientId, flowConfig, verifier, listener, controller } = flow;
    try {
      const code = await listener.result;
      const result = await exchangePkceCode(flowConfig, code, verifier, {
        callbackUrl: listener.callbackUrl,
        fetchFn: this.fetchFn,
        signal: controller.signal
      });
      if (result.scope && !hasGitLabApiReadScope(result.scope)) {
        throw new Error(
          `${displayLabel} granted insufficient OAuth scopes (${result.scope}). Sign in with a Personal Access Token or an OAuth app that grants api access.`
        );
      }

      const accountInfo = await fetchGitLabAccount(host, baseUrl, result.accessToken, this.fetchFn, controller.signal);
      if (controller.signal.aborted || this.isDisposed) {
        return;
      }

      const saved = await this.persistOAuthResult(ownerId, {
        kind: 'gitlab',
        host,
        baseUrl,
        request,
        clientId,
        result: { ...result, account: accountInfo?.account ?? result.account, scope: result.scope ?? accountInfo?.scopes }
      });
      this.parts.pushFlowEvent(ownerId, { flowId, kind: 'gitlab', host, status: 'completed', credential: saved });
    } catch (error) {
      if (!controller.signal.aborted && !this.isDisposed) {
        this.parts.pushFlowEvent(ownerId, {
          flowId,
          kind: 'gitlab',
          host,
          status: 'error',
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
  }

  private async persistOAuthResult(
    ownerId: string,
    input: {
      kind: 'github' | 'gitlab';
      host: string;
      baseUrl: string;
      request: GitOAuthStartRequest;
      clientId: string;
      result: OAuthTokenResult;
    }
  ): Promise<GitCredential> {
    const { kind, host, baseUrl, request, clientId, result } = input;
    let saved: GitCredential | null = null;
    if (request.credentialId) {
      saved = await this.parts.credentials.update(ownerId, request.credentialId, {
        ...(request.label?.trim() ? { label: request.label.trim() } : {}),
        ...(request.pathPrefix !== undefined ? { pathPrefix: request.pathPrefix } : {}),
        secret: result.accessToken,
        authMethod: 'oauth',
        baseUrl,
        account: result.account ?? '',
        refreshToken: result.refreshToken ?? '',
        expiresAt: result.expiresAt ?? null,
        scopes: result.scope ?? '',
        clientId,
        needsSignIn: false
      });
    }

    if (!saved) {
      const defaultLabel =
        request.label?.trim() ||
        (kind === 'github'
          ? result.account
            ? `GitHub (${result.account})`
            : 'GitHub'
          : host === 'gitlab.com'
            ? result.account
              ? `GitLab (${result.account})`
              : 'GitLab'
            : host);
      saved = await this.parts.credentials.add(ownerId, {
        label: defaultLabel,
        kind,
        authMethod: 'oauth',
        host,
        baseUrl,
        pathPrefix: request.pathPrefix,
        secret: result.accessToken,
        account: result.account,
        refreshToken: result.refreshToken,
        expiresAt: result.expiresAt ?? null,
        scopes: result.scope,
        clientId
      });
    }

    await this.parts.changed(ownerId);
    this.parts.pushChanged(ownerId);

    return saved;
  }

  private async refreshOAuthSecret(ownerId: string, credential: GitCredential, refreshToken: string): Promise<GitSecret | null> {
    const baseUrl = normalizeGitBaseUrl(credential.baseUrl, credential.host);
    const clientId =
      credential.clientId || (credential.kind === 'github' ? DEFAULT_GITHUB_CLIENT_ID : credential.host === 'gitlab.com' ? DEFAULT_GITLAB_CLIENT_ID : '');
    if (!clientId) {
      await this.parts.credentials.markNeedsSignIn(ownerId, credential.id);
      this.parts.pushChanged(ownerId);

      return null;
    }

    try {
      const refreshed = await refreshAccessToken(
        credential.kind === 'github'
          ? {
              deviceAuthorizationUrl: `${baseUrl}/login/device/code`,
              tokenUrl: `${baseUrl}/login/oauth/access_token`,
              clientId,
              headers: () => ({ Accept: 'application/json' })
            }
          : {
              deviceAuthorizationUrl: `${baseUrl}/oauth/authorize`,
              tokenUrl: `${baseUrl}/oauth/token`,
              clientId,
              encoding: 'form'
            },
        refreshToken,
        this.fetchFn
      );
      await this.parts.credentials.update(ownerId, credential.id, {
        secret: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? refreshToken,
        expiresAt: refreshed.expiresAt ?? null,
        ...(refreshed.scope ? { scopes: refreshed.scope } : {}),
        needsSignIn: false
      });

      return {
        username: credential.kind === 'password' ? credential.username : FIXED_USERNAMES[credential.kind],
        secret: refreshed.accessToken
      };
    } catch (error) {
      if (error instanceof DeviceAuthError && error.invalidGrant) {
        await this.parts.credentials.markNeedsSignIn(ownerId, credential.id);
        this.parts.pushChanged(ownerId);
      }

      throw error;
    }
  }
}

/** Small owner-scoped adapter passed to features on `FeatureContext.gitAuth` / `ControlContext.gitAuth`. */
export function createFeatureGitAuth(
  ownerId: string,
  credentials: Pick<GitCredentials, 'list' | 'get' | 'markNeedsSignIn'>,
  auth: Pick<GitAuthService, 'resolveSecret' | 'tokenForHost'>,
  onChanged?: () => void
) {
  return {
    list: () => credentials.list(ownerId),
    tokenFor: async (host: string, path?: string) => {
      const resolved = await auth.tokenForHost(ownerId, host, path);
      if (!resolved) {
        return null;
      }

      return { credential: resolved.credential, token: resolved.secret.secret };
    },
    tokenById: async (credentialId: string) => {
      const credential = await credentials.get(ownerId, credentialId);
      if (!credential || credential.needsSignIn) {
        return null;
      }

      const secret = await auth.resolveSecret(ownerId, credentialId);
      if (!secret) {
        return null;
      }

      return { credential, token: secret.secret };
    },
    markNeedsSignIn: async (credentialId: string) => {
      await credentials.markNeedsSignIn(ownerId, credentialId);
      onChanged?.();
    },
    fetchFor:
      (host: string, baseFetch: typeof fetch = fetch): typeof fetch =>
      async (input, init) => {
        const resolved = await auth.tokenForHost(ownerId, host);
        if (!resolved) {
          throw new Error(`Sign in to ${host === 'github.com' ? 'GitHub' : host} first.`);
        }

        const headers = new Headers(init?.headers);
        headers.set('Authorization', `Bearer ${resolved.secret.secret}`);
        const response = await baseFetch(input, { ...init, headers });
        if (response.status === 401) {
          await credentials.markNeedsSignIn(ownerId, resolved.credential.id);
          onChanged?.();
        }

        return response;
      }
  };
}
