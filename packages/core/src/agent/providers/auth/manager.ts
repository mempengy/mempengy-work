import { randomBytes } from 'node:crypto';
import type { ProviderAuthState } from '@mempengy/shared/ipc';
import type { Settings } from '../../../settings';
import type { ProviderRegistry } from '../registry';
import { DeviceAuthError, isSafeAuthUrl, pollDeviceToken, startDeviceAuth, type OAuthTokenResult, type PollOptions } from './device-code';
import { buildPkceAuthorizeUrl, exchangePkceCode, generatePkcePair, listenForPkceCallback, type PkceHookContext } from './pkce';
import { copy } from '@mempengy/themes/active';

interface ActiveFlow {
  state: ProviderAuthState;
  openUrl: string;
  cancel: () => void;
}

export interface ProviderAuthManagerOptions {
  fetch?: typeof fetch;
  openExternal?: (url: string) => void;
  pollOptions?: Omit<PollOptions, 'fetch' | 'signal'>;
}

/**
 * Coordinates interactive provider sign-in flows (OAuth device-code and Authorization Code + PKCE)
 * across main process and renderer. Keeps one active flow per provider,
 * pushes live state transitions to listeners, and persists tokens via Settings.
 */
export class ProviderAuthManager {
  private readonly active = new Map<string, ActiveFlow>();
  private readonly listeners = new Set<(state: ProviderAuthState) => void>();
  private readonly fetchFn: typeof fetch;
  private readonly openExternal?: (url: string) => void;
  private readonly pollOptions?: Omit<PollOptions, 'fetch' | 'signal'>;

  constructor(
    private readonly settings: Settings,
    private readonly providers: ProviderRegistry,
    opts: ProviderAuthManagerOptions = {}
  ) {
    this.fetchFn = opts.fetch ?? fetch;
    this.openExternal = opts.openExternal;
    this.pollOptions = opts.pollOptions;
  }

  onStateChange(listener: (state: ProviderAuthState) => void): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  private emit(state: ProviderAuthState) {
    for (const fn of this.listeners) {
      fn(state);
    }
  }

  private isDisposed = false;
  /** Sign-ins that asked the provider or are opening a port and have no flow yet. */
  private starting = 0;

  /** Whether a sign-in is starting or waiting for the person. */
  isBusy(): boolean {
    return this.starting > 0 || this.active.size > 0;
  }

  /** The user's manager is being closed: every sign-in is cancelled, none can start, and nobody hears of it any more. */
  dispose(): void {
    this.isDisposed = true;
    this.cancel();
    this.listeners.clear();
  }

  getState(providerId: string): ProviderAuthState {
    return this.active.get(providerId)?.state ?? { providerId, status: 'idle' };
  }

  private async finishAuth(providerId: string, flow: ActiveFlow, tokens: OAuthTokenResult) {
    if (this.active.get(providerId) !== flow) {
      return;
    }

    this.settings.setCredential(providerId, {
      kind: 'oauth',
      accessToken: tokens.accessToken,
      ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
      ...(tokens.expiresAt !== undefined ? { expiresAt: tokens.expiresAt } : {}),
      ...(tokens.scope ? { scope: tokens.scope } : {}),
      ...(tokens.account ? { account: tokens.account } : {}),
      ...(tokens.clientId ? { clientId: tokens.clientId } : {})
    });
    this.providers.clearUsageCache(providerId);
    try {
      const entries = await this.providers.listModels(providerId, { apiKey: tokens.accessToken });
      this.settings.setProviderModels(providerId, entries);
    } catch {
      /* credential is saved; model list will retry on next launch */
    }

    void this.providers.getUsageLimits(providerId, { force: true });
    this.active.delete(providerId);
    this.emit({ providerId, status: 'authorized' });
  }

  private handleAuthError(providerId: string, flow: ActiveFlow, err: unknown) {
    if (this.active.get(providerId) !== flow) {
      return;
    }

    this.active.delete(providerId);
    if (err instanceof DeviceAuthError && err.code === 'cancelled') {
      this.emit({ providerId, status: 'idle' });

      return;
    }

    this.emit({ providerId, status: 'error', message: err instanceof Error ? err.message : String(err) });
  }

  /** Initiates the provider's configured interactive browser auth flow (device-code or PKCE). */
  async startDeviceAuth(providerId: string): Promise<ProviderAuthState> {
    this.assertOpen();
    const provider = this.providers.get(providerId);
    this.starting++;
    try {
      if (provider?.deviceCodeFlow) {
        return await this.startDeviceCodeFlow(providerId, provider.deviceCodeFlow);
      }

      if (provider?.pkceFlow) {
        return await this.startPkceFlow(providerId, provider.pkceFlow);
      }

      throw new Error(copy.system.auth.unsupported(providerId));
    } finally {
      this.starting--;
    }
  }

  private assertOpen() {
    if (this.isDisposed) {
      throw new Error(copy.system.auth.cancelled);
    }
  }

  private async startDeviceCodeFlow(
    providerId: string,
    cfg: NonNullable<ReturnType<ProviderRegistry['get']>>['deviceCodeFlow'] & {}
  ): Promise<ProviderAuthState> {
    this.cancel(providerId);

    const auth = await startDeviceAuth(cfg, this.fetchFn);
    this.assertOpen();
    const abort = new AbortController();
    const pending: ProviderAuthState = {
      providerId,
      status: 'pending',
      userCode: auth.userCode,
      verificationUri: auth.verificationUri,
      ...(auth.verificationUriComplete ? { verificationUriComplete: auth.verificationUriComplete } : {}),
      expiresAt: auth.expiresAt
    };

    const flow: ActiveFlow = {
      state: pending,
      openUrl: auth.verificationUriComplete ?? auth.verificationUri,
      cancel: () => abort.abort()
    };
    this.active.set(providerId, flow);
    this.emit(pending);

    void pollDeviceToken(cfg, auth, { ...this.pollOptions, fetch: this.fetchFn, signal: abort.signal })
      .then((tokens) => this.finishAuth(providerId, flow, tokens))
      .catch((err) => this.handleAuthError(providerId, flow, err));

    return pending;
  }

  private async startPkceFlow(providerId: string, cfg: NonNullable<ReturnType<ProviderRegistry['get']>>['pkceFlow'] & {}): Promise<ProviderAuthState> {
    this.cancel(providerId);

    const { verifier, challenge } = generatePkcePair();
    const expectedState = cfg.useState === false ? undefined : randomBytes(16).toString('hex');
    const timeoutMs = cfg.timeoutMs ?? 5 * 60_000;
    const abort = new AbortController();
    const hookContext: PkceHookContext = {
      providerId,
      registration: this.settings.getRegistration(providerId),
      saveRegistration: (registration) => this.settings.setRegistration(providerId, registration),
      fetchFn: this.fetchFn,
      signal: abort.signal
    };
    const begin = cfg.hooks?.begin(hookContext);
    const listener = await listenForPkceCallback({ expectedState, timeoutMs, callbackPath: cfg.callbackPath });
    if (this.isDisposed) {
      void listener.result.catch(() => undefined);
      listener.cancel();
      this.assertOpen();
    }

    const authorizeUrl = buildPkceAuthorizeUrl(
      begin ? { ...cfg, clientId: begin.clientId, extraAuthorizeParams: { ...cfg.extraAuthorizeParams, ...begin.params } } : cfg,
      listener.callbackUrl,
      challenge,
      expectedState
    );

    const pending: ProviderAuthState = {
      providerId,
      status: 'pending',
      verificationUri: new URL(authorizeUrl).origin + new URL(authorizeUrl).pathname,
      verificationUriComplete: authorizeUrl,
      expiresAt: Date.now() + timeoutMs
    };

    const flow: ActiveFlow = {
      state: pending,
      openUrl: authorizeUrl,
      cancel: () => {
        abort.abort();
        listener.cancel();
      }
    };
    this.active.set(providerId, flow);
    this.emit(pending);

    void listener.result
      .then((code) =>
        cfg.hooks
          ? cfg.hooks.complete(hookContext, {
              code,
              verifier,
              callbackUrl: listener.callbackUrl,
              callbackParams: listener.callbackParams(),
              attempt: begin?.attempt
            })
          : exchangePkceCode(cfg, code, verifier, { callbackUrl: listener.callbackUrl, fetchFn: this.fetchFn, signal: abort.signal })
      )
      .then((tokens) => this.finishAuth(providerId, flow, tokens))
      .catch((err) => this.handleAuthError(providerId, flow, err));

    return pending;
  }

  /** Opens the pending verification/authorization URL in the user's browser after verifying it uses https:. */
  openAuthUrl(providerId: string) {
    const flow = this.active.get(providerId);
    if (!flow) {
      return;
    }

    if (!isSafeAuthUrl(flow.openUrl)) {
      throw new Error(copy.system.auth.unsafeUrl);
    }

    this.openExternal?.(flow.openUrl);
  }

  /** Cancels an active sign-in flow for one provider (or all when omitted). */
  cancel(providerId?: string) {
    if (providerId) {
      const flow = this.active.get(providerId);
      if (!flow) {
        return;
      }

      this.active.delete(providerId);
      flow.cancel();
      this.emit({ providerId, status: 'idle' });

      return;
    }

    for (const [id, flow] of this.active) {
      this.active.delete(id);
      flow.cancel();
      this.emit({ providerId: id, status: 'idle' });
    }
  }
}
