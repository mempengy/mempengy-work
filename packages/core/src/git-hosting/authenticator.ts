// Every git sign-in, for every provider: the device flow and PKCE, token renewal, token checks, and the signed-in HTTP client providers
// call their API with. A provider only describes its OAuth (`GitOAuthSpec`); this runs it. Where the OAuth app comes from, in order: the
// server's own (the administrator's, or one the person gave for their server), the provider's built-in app, registering one on the server,
// or none, in which case the person is asked for a token.
import { randomBytes, randomUUID } from 'node:crypto';
import type { GitAccountInfo, GitOAuthFlowEvent, GitOAuthFlowStart, GitOAuthStartRequest, GitVerifyResult } from '@mempengy/shared/git-hosting/types';
import { renderOAuthPage } from '../oauth-page';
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
import type { GitAccounts } from './accounts';
import type { GitIdentity, GitOAuthClient, GitServer } from './contract';
import type { GitServerDirectory, ResolvedServer } from './directory';

/** The loopback address a desktop sign-in returns to. Fixed, so it can be registered with a host's OAuth app. */
export const LOOPBACK_PORT = 43821;
export const LOOPBACK_PATH = '/callback';
/** Where a Hub's sign-ins return to, under its public address. */
export const HUB_CALLBACK_PATH = '/oauth/git/callback';

/** What goes into one request to an account's server. */
export interface GitSecret {
  username: string;
  secret: string;
}

export type GitRedirect = { kind: 'loopback' } | { kind: 'hub'; publicUrl: string };

/** Distributed renewal lock (e.g. `Renewals` on PostgreSQL) so multi-replica Hubs never race on rotating refresh tokens. */
export interface GitRenewalLock {
  run<Value>(
    ownerId: string,
    name: string,
    renewal: {
      read(): Promise<Value | undefined>;
      isStale(value: Value): boolean;
      renew(value: Value): Promise<Value | undefined>;
    }
  ): Promise<Value | undefined>;
}

/** Shared PKCE callback state (e.g. `oauth_pending_states` on PostgreSQL) so any Hub replica can complete a sign-in callback. */
export interface GitPendingPkceRecord {
  ownerId: string;
  flowId: string;
  serverId: string;
  client: GitOAuthClient;
  verifier: string;
  callbackUrl: string;
  request: GitOAuthStartRequest;
}

export interface GitOAuthPendingStore {
  save(state: string, record: GitPendingPkceRecord, expiresAt: number): Promise<void>;
  take(state: string): Promise<GitPendingPkceRecord | null>;
  remove(state: string): Promise<void>;
}

export interface GitAuthenticatorParts {
  accounts: GitAccounts;
  directory: GitServerDirectory;
  redirect: GitRedirect;
  appName: string;
  openExternal: (ownerId: string, url: string) => void;
  pushFlowEvent: (ownerId: string, event: GitOAuthFlowEvent) => void;
  /** An account was added, renewed or refused. */
  changed: (ownerId: string) => Promise<void>;
  renewals?: GitRenewalLock;
  pendingStore?: GitOAuthPendingStore;
  fetchFn?: typeof fetch;
}

/** A sign-in on a Hub, waiting for the browser to come back with its code. */
interface PendingCallback {
  ownerId: string;
  flowId: string;
  finish: (code: string) => Promise<void>;
  fail: (error: Error) => void;
  expiresAt: number;
}

const FLOW_TIMEOUT_MS = 10 * 60_000;

export class GitAuthenticator {
  private readonly activeFlows = new Map<string, AbortController>();
  private readonly pendingCallbacks = new Map<string, PendingCallback>();
  private readonly inflightRenewals = new Map<string, Promise<GitSecret | null>>();
  private readonly fetchFn: typeof fetch;
  private isDisposed = false;

  constructor(private readonly parts: GitAuthenticatorParts) {
    this.fetchFn = parts.fetchFn ?? fetch;
  }

  /** The address to register with a host's OAuth app for this app. */
  get redirectUri(): string {
    return this.parts.redirect.kind === 'hub' ? `${this.parts.redirect.publicUrl}${HUB_CALLBACK_PATH}` : `http://127.0.0.1:${LOOPBACK_PORT}${LOOPBACK_PATH}`;
  }

  /** The user name and a fresh secret for an account, renewing an OAuth token that is about to expire (or when `isForced` after a 401). */
  async secretOf(ownerId: string, accountId: string, isForced = false): Promise<GitSecret | null> {
    const stored = await this.parts.accounts.stored(ownerId, accountId);
    if (!stored) {
      return null;
    }

    const { account, resolved, secret, refreshToken, expiresAt } = stored;
    const username = account.method === 'password' ? account.username : resolved.provider.transport.cloneUsername;
    const isStale = Boolean(refreshToken) && (isForced || (expiresAt !== null && Date.now() >= expiresAt - 60_000));
    if (account.method !== 'oauth' || !isStale) {
      return { username, secret };
    }

    if (this.parts.renewals) {
      const renewed = await this.parts.renewals.run<GitSecret | null>(ownerId, `git:${accountId}`, {
        read: async () => {
          const latest = await this.parts.accounts.stored(ownerId, accountId);
          if (!latest) {
            return null;
          }

          return { username: latest.resolved.provider.transport.cloneUsername, secret: latest.secret };
        },
        isStale: (current) => {
          if (!current) {
            return false;
          }

          // If another replica already replaced the secret while we waited for the lock, use the new one.
          return current.secret === secret;
        },
        renew: () => this.renew(ownerId, stored.account, stored.resolved, refreshToken, stored.clientId)
      });

      return renewed ?? null;
    }

    const key = `${ownerId}:${accountId}`;
    const running = this.inflightRenewals.get(key);
    if (running) {
      return running;
    }

    const renewal = this.renew(ownerId, stored.account, stored.resolved, refreshToken, stored.clientId).finally(() => this.inflightRenewals.delete(key));
    this.inflightRenewals.set(key, renewal);

    return renewal;
  }

  /**
   * A `fetch` signed in with a token, that reaches only the server's API origins and its own.
   * On a 401, refreshes an OAuth token once and retries (when the body is replayable); calls `onRefused` if it still fails.
   */
  httpFor(
    resolved: ResolvedServer,
    token: () => Promise<string | null>,
    onRefused?: () => Promise<void>,
    refresh?: () => Promise<string | null>
  ): typeof fetch {
    const { server, provider } = resolved;
    const origins = new Set([new URL(server.baseUrl).origin, ...provider.transport.apiOrigins(server).map((origin) => new URL(origin).origin)]);

    return async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (!origins.has(url.origin)) {
        throw new Error(`An account for ${server.host} is not sent to ${url.host}.`);
      }

      const secret = await token();
      if (!secret) {
        throw new Error(`Sign in to ${server.label} first.`);
      }

      const sendWith = (bearer: string) => {
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        headers.set('Authorization', `Bearer ${bearer}`);

        return this.fetchFn(input, { ...init, headers });
      };

      let response = await sendWith(secret);
      const isStreamBody = typeof ReadableStream !== 'undefined' && init?.body instanceof ReadableStream;
      if (response.status === 401 && refresh && !isStreamBody && !(input instanceof Request)) {
        const fresh = await refresh();
        if (fresh && fresh !== secret) {
          response = await sendWith(fresh);
        }
      }

      if (response.status === 401) {
        await onRefused?.();
      }

      return response;
    };
  }

  /** Who a token belongs to, checked against the scopes the provider needs. */
  async verify(resolved: ResolvedServer, token: string): Promise<GitVerifyResult> {
    try {
      const identity = await this.identify(resolved, token);

      return { isValid: true, identity: identity.handle, scopes: identity.scopes };
    } catch (error) {
      return { isValid: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Starts a sign-in with the server's OAuth app. Without one, says a token is needed, and why. */
  async start(ownerId: string, request: GitOAuthStartRequest, existing: GitAccountInfo | null): Promise<GitOAuthFlowStart> {
    if (this.isDisposed) {
      throw new Error('Git sign-in has closed.');
    }

    const resolved = await this.parts.directory.get(ownerId, request.serverId);
    if (!resolved) {
      throw new Error('That git server is not here.');
    }

    const oauth = resolved.provider.auth.oauth;
    if (!oauth || !this.parts.directory.canOfferOAuth(resolved)) {
      return { flowId: '', kind: 'token_required', reason: `${resolved.server.label} has no OAuth app for this app. Sign in with a token instead.` };
    }

    const client = await this.clientFor(ownerId, resolved, existing);
    if (!client) {
      return { flowId: '', kind: 'token_required', reason: `${resolved.server.label} does not let this app register itself. Sign in with a token instead.` };
    }

    const flow = { ownerId, resolved, client, request };

    return oauth.flow === 'device' ? this.startDevice(flow) : this.startPkce(flow);
  }

  cancel(flowId: string): void {
    this.activeFlows.get(flowId)?.abort();
    this.activeFlows.delete(flowId);
  }

  /** The browser came back to the Hub from a host's sign-in page. */
  async finishCallback(url: URL): Promise<{ status: number; html: string }> {
    const page = (status: number, title: string, body: string) => ({ status, html: renderOAuthPage(title, body, status < 400) });
    const state = url.searchParams.get('state') ?? '';
    const code = url.searchParams.get('code');
    const refusal = url.searchParams.get('error');

    if (this.parts.pendingStore) {
      const stored = await this.parts.pendingStore.take(state);
      if (!stored) {
        return page(400, 'Sign-in failed', 'This sign-in has expired. Start it again from the app.');
      }

      const resolved = await this.parts.directory.get(stored.ownerId, stored.serverId);
      if (!resolved?.provider.auth.oauth) {
        return page(400, 'Sign-in failed', 'That git server is no longer available.');
      }

      const flow: SignInFlow = { ownerId: stored.ownerId, resolved, client: stored.client, request: stored.request };
      if (!code) {
        this.fail(
          flow,
          stored.flowId,
          new AbortController().signal,
          new Error(refusal ? `The host refused the sign-in: ${refusal}.` : 'The host sent no sign-in code.')
        );

        return page(400, 'Sign-in failed', 'The host did not sign you in. Go back to the app and try again.');
      }

      const oauth = resolved.provider.auth.oauth;
      const endpoints = oauth.endpoints(resolved.server);
      const config: PkceFlowConfig = {
        authorizeUrl: endpoints.authorize ?? '',
        tokenUrl: endpoints.token,
        clientId: stored.client.clientId,
        scope: (stored.client.scopes ?? oauth.scopes).join(' '),
        encoding: oauth.encoding ?? 'form',
        callbackPath: LOOPBACK_PATH,
        headers: () => this.tokenHeaders(stored.client, oauth.clientAuth),
        extraAuthorizeParams: { response_type: 'code' },
        extraTokenParams: this.tokenParams(stored.client, oauth.clientAuth)
      };
      try {
        const tokens = await exchangePkceCode(config, code, stored.verifier, { callbackUrl: stored.callbackUrl, fetchFn: this.fetchFn });
        await this.complete(flow, stored.flowId, new AbortController().signal, tokens);
      } catch (error) {
        this.fail(flow, stored.flowId, new AbortController().signal, error);
      }

      return page(200, 'Signed in', 'You can close this tab and go back to the app.');
    }

    const pending = this.pendingCallbacks.get(state);
    this.pendingCallbacks.delete(state);
    if (!pending || pending.expiresAt < Date.now()) {
      return page(400, 'Sign-in failed', 'This sign-in has expired. Start it again from the app.');
    }

    if (!code) {
      pending.fail(new Error(refusal ? `The host refused the sign-in: ${refusal}.` : 'The host sent no sign-in code.'));

      return page(400, 'Sign-in failed', 'The host did not sign you in. Go back to the app and try again.');
    }

    await pending.finish(code);

    return page(200, 'Signed in', 'You can close this tab and go back to the app.');
  }

  async dispose(): Promise<void> {
    this.isDisposed = true;
    for (const controller of this.activeFlows.values()) {
      controller.abort();
    }

    this.activeFlows.clear();
    this.pendingCallbacks.clear();
    await Promise.allSettled([...this.inflightRenewals.values()]);
  }

  private async identify(resolved: ResolvedServer, token: string): Promise<GitIdentity> {
    const identity = await resolved.provider.identify(
      this.httpFor(resolved, async () => token),
      resolved.server
    );
    const required = resolved.provider.auth.requiredScopes ?? [];
    const granted = new Set((identity.scopes ?? '').split(/[\s,]+/).filter(Boolean));
    if (identity.scopes && required.length && !required.some((set) => set.every((scope) => granted.has(scope)))) {
      throw new Error(
        `This token is missing the scopes it needs (granted: ${identity.scopes}; needs one of: ${required.map((set) => set.join(' ')).join(' or ')}).`
      );
    }

    return identity;
  }

  /** The OAuth app to sign in with: the server's, the one an earlier sign-in used, the provider's own, or one registered now. */
  private async clientFor(ownerId: string, resolved: ResolvedServer, existing: GitAccountInfo | null): Promise<GitOAuthClient | null> {
    const { server, provider } = resolved;
    const oauth = provider.auth.oauth!;
    if (server.oauthClient) {
      return server.oauthClient;
    }

    const earlier = existing ? (await this.parts.accounts.stored(ownerId, existing.id))?.clientId : undefined;
    const builtIn = earlier || oauth.builtInClientId?.(server);
    if (builtIn) {
      return { clientId: builtIn };
    }

    const endpoint = oauth.endpoints(server).register;

    return endpoint ? this.register(endpoint, oauth.scopes) : null;
  }

  /** Registers this app on the server (RFC 7591), where the server allows it. Null when it does not, or grants too little. */
  private async register(endpoint: string, scopes: string[]): Promise<GitOAuthClient | null> {
    if (!isSafeAuthUrl(endpoint)) {
      return null;
    }

    try {
      const response = await this.fetchFn(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          client_name: this.parts.appName,
          redirect_uris: [this.redirectUri],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
          scope: scopes.join(' ')
        }),
        signal: AbortSignal.timeout(10_000)
      });
      if (!response.ok) {
        return null;
      }

      const body = (await response.json()) as { client_id?: unknown; scope?: unknown };
      const clientId = typeof body.client_id === 'string' ? body.client_id.trim() : '';
      const granted = typeof body.scope === 'string' ? new Set(body.scope.split(/\s+/)) : null;
      if (!clientId || (granted && scopes.some((scope) => !granted.has(scope)))) {
        return null;
      }

      return { clientId };
    } catch {
      return null;
    }
  }

  private tokenParams(client: GitOAuthClient, clientAuth?: 'body' | 'basic'): Record<string, string> {
    return client.clientSecret && clientAuth !== 'basic' ? { client_secret: client.clientSecret } : {};
  }

  private tokenHeaders(client: GitOAuthClient, clientAuth?: 'body' | 'basic'): Record<string, string> {
    if (client.clientSecret && clientAuth === 'basic') {
      return {
        Accept: 'application/json',
        Authorization: `Basic ${Buffer.from(`${client.clientId}:${client.clientSecret}`).toString('base64')}`
      };
    }

    return { Accept: 'application/json' };
  }

  private async startDevice(flow: SignInFlow): Promise<GitOAuthFlowStart> {
    const { ownerId, resolved, client } = flow;
    const oauth = resolved.provider.auth.oauth!;
    const endpoints = oauth.endpoints(resolved.server);
    const config: DeviceCodeFlowConfig = {
      deviceAuthorizationUrl: endpoints.device ?? '',
      tokenUrl: endpoints.token,
      clientId: client.clientId,
      scope: (client.scopes ?? oauth.scopes).join(' '),
      encoding: oauth.encoding ?? 'form',
      headers: () => this.tokenHeaders(client, oauth.clientAuth),
      extraTokenParams: this.tokenParams(client, oauth.clientAuth)
    };
    const authorization = await startDeviceAuth(config, this.fetchFn);
    const flowId = `git-${randomUUID()}`;
    const controller = new AbortController();
    this.activeFlows.set(flowId, controller);
    this.parts.openExternal(ownerId, authorization.verificationUriComplete ?? authorization.verificationUri);
    void pollDeviceToken(config, authorization, { fetch: this.fetchFn, signal: controller.signal })
      .then((tokens) => this.complete(flow, flowId, controller.signal, tokens))
      .catch((error) => this.fail(flow, flowId, controller.signal, error))
      .finally(() => this.activeFlows.delete(flowId));

    return {
      flowId,
      kind: 'device',
      userCode: authorization.userCode,
      verificationUri: authorization.verificationUri,
      expiresAt: authorization.expiresAt
    };
  }

  private async startPkce(flow: SignInFlow): Promise<GitOAuthFlowStart> {
    const { ownerId, resolved, client } = flow;
    const oauth = resolved.provider.auth.oauth!;
    const endpoints = oauth.endpoints(resolved.server);
    const config: PkceFlowConfig = {
      authorizeUrl: endpoints.authorize ?? '',
      tokenUrl: endpoints.token,
      clientId: client.clientId,
      scope: (client.scopes ?? oauth.scopes).join(' '),
      encoding: oauth.encoding ?? 'form',
      callbackPath: LOOPBACK_PATH,
      headers: () => this.tokenHeaders(client, oauth.clientAuth),
      extraAuthorizeParams: { response_type: 'code' },
      extraTokenParams: this.tokenParams(client, oauth.clientAuth)
    };
    const pkce = generatePkcePair();
    const state = randomBytes(16).toString('base64url');
    const flowId = `git-${randomUUID()}`;
    const controller = new AbortController();
    const exchange = async (code: string, callbackUrl: string) => {
      const tokens = await exchangePkceCode(config, code, pkce.verifier, { callbackUrl, fetchFn: this.fetchFn, signal: controller.signal });
      await this.complete(flow, flowId, controller.signal, tokens);
    };

    if (this.parts.redirect.kind === 'hub') {
      const callbackUrl = this.redirectUri;
      const expiresAt = Date.now() + FLOW_TIMEOUT_MS;
      this.activeFlows.set(flowId, controller);
      if (this.parts.pendingStore) {
        await this.parts.pendingStore.save(
          state,
          { ownerId, flowId, serverId: resolved.server.id, client, verifier: pkce.verifier, callbackUrl, request: flow.request },
          expiresAt
        );
        controller.signal.addEventListener('abort', () => void this.parts.pendingStore?.remove(state), { once: true });
      } else {
        this.pendingCallbacks.set(state, {
          ownerId,
          flowId,
          expiresAt,
          finish: (code) => exchange(code, callbackUrl).catch((error) => this.fail(flow, flowId, controller.signal, error)),
          fail: (error) => this.fail(flow, flowId, controller.signal, error)
        });
        controller.signal.addEventListener('abort', () => this.pendingCallbacks.delete(state), { once: true });
      }

      const authorizeUrl = buildPkceAuthorizeUrl(config, callbackUrl, pkce.challenge, state);
      this.parts.openExternal(ownerId, authorizeUrl);

      return { flowId, kind: 'pkce', verificationUri: authorizeUrl };
    }

    const listener = await listenForPkceCallback({ port: LOOPBACK_PORT, callbackPath: LOOPBACK_PATH, expectedState: state });
    if (this.isDisposed) {
      listener.close();
      throw new Error('Git sign-in has closed.');
    }

    this.activeFlows.set(flowId, controller);
    controller.signal.addEventListener('abort', () => listener.close(), { once: true });
    const authorizeUrl = buildPkceAuthorizeUrl(config, listener.callbackUrl, pkce.challenge, state);
    this.parts.openExternal(ownerId, authorizeUrl);
    void listener.result
      .then((code) => exchange(code, listener.callbackUrl))
      .catch((error) => this.fail(flow, flowId, controller.signal, error))
      .finally(() => {
        listener.close();
        this.activeFlows.delete(flowId);
      });

    return { flowId, kind: 'pkce', verificationUri: authorizeUrl };
  }

  /** The host signed the person in: who is it, and the account made or renewed with it. */
  private async complete(flow: SignInFlow, flowId: string, signal: AbortSignal, tokens: OAuthTokenResult): Promise<void> {
    const { ownerId, resolved, client, request } = flow;
    const identity = await this.identify(resolved, tokens.accessToken);
    if (signal.aborted || this.isDisposed) {
      return;
    }

    const fields = {
      method: 'oauth' as const,
      secret: tokens.accessToken,
      refreshToken: tokens.refreshToken ?? '',
      expiresAt: tokens.expiresAt ?? null,
      clientId: client.clientId,
      identity: identity.handle ?? '',
      scopes: tokens.scope ?? identity.scopes ?? ''
    };
    const label = request.label?.trim();
    const renewed = request.accountId
      ? await this.parts.accounts.update(ownerId, request.accountId, {
          ...fields,
          ...(label ? { label } : {}),
          ...(request.pathPrefix !== undefined ? { pathPrefix: request.pathPrefix } : {}),
          needsSignIn: false
        })
      : null;
    const account =
      renewed ??
      (await this.parts.accounts.add(ownerId, {
        ...fields,
        serverId: resolved.server.id,
        label: label || (identity.handle ? `${resolved.server.label} (${identity.handle})` : resolved.server.label),
        pathPrefix: request.pathPrefix
      }));
    await this.parts.changed(ownerId);
    this.parts.pushFlowEvent(ownerId, { flowId, serverId: resolved.server.id, status: 'completed', account });
  }

  private fail(flow: SignInFlow, flowId: string, signal: AbortSignal, error: unknown): void {
    if (signal.aborted || this.isDisposed) {
      return;
    }

    this.parts.pushFlowEvent(flow.ownerId, {
      flowId,
      serverId: flow.resolved.server.id,
      status: 'error',
      error: error instanceof Error ? error.message : String(error)
    });
  }

  private async renew(ownerId: string, account: GitAccountInfo, resolved: ResolvedServer, refreshToken: string, clientId: string): Promise<GitSecret | null> {
    const oauth = resolved.provider.auth.oauth;
    const client = resolved.server.oauthClient?.clientId === clientId ? resolved.server.oauthClient : { clientId };
    if (!oauth || !clientId || (oauth.clientType === 'confidential' && !client.clientSecret)) {
      await this.refuse(ownerId, account.id);

      return null;
    }

    try {
      const endpoints = oauth.endpoints(resolved.server);
      const renewed = await refreshAccessToken(
        {
          deviceAuthorizationUrl: endpoints.device ?? endpoints.authorize ?? '',
          tokenUrl: endpoints.token,
          clientId,
          encoding: oauth.encoding ?? 'form',
          headers: () => this.tokenHeaders(client, oauth.clientAuth),
          extraTokenParams: this.tokenParams(client, oauth.clientAuth)
        },
        refreshToken,
        this.fetchFn
      );
      await this.parts.accounts.update(ownerId, account.id, {
        secret: renewed.accessToken,
        refreshToken: renewed.refreshToken ?? refreshToken,
        expiresAt: renewed.expiresAt ?? null,
        ...(renewed.scope ? { scopes: renewed.scope } : {}),
        needsSignIn: false
      });

      return { username: resolved.provider.transport.cloneUsername, secret: renewed.accessToken };
    } catch (error) {
      if (error instanceof DeviceAuthError && error.invalidGrant) {
        await this.refuse(ownerId, account.id);
      }

      return null;
    }
  }

  private async refuse(ownerId: string, accountId: string): Promise<void> {
    await this.parts.accounts.markNeedsSignIn(ownerId, accountId);
    await this.parts.changed(ownerId);
  }
}

interface SignInFlow {
  ownerId: string;
  resolved: ResolvedServer;
  client: GitOAuthClient;
  request: GitOAuthStartRequest;
}

export type { GitServer };
