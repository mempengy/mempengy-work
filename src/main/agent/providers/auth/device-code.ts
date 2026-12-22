import { copy } from '../../../../themes/active';

export interface DeviceAuthorization {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresAt: number;
  intervalMs: number;
}

export interface OAuthTokenResult {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  scope?: string;
  account?: string;
}

/**
 * Declarative configuration for an OAuth 2.0 Device Authorization Grant (RFC 8628).
 * Any ModelProvider that supports device-code sign-in exposes one of these configs.
 */
export interface DeviceCodeFlowConfig {
  deviceAuthorizationUrl: string;
  tokenUrl: string;
  clientId: string;
  scope?: string;
  /** Optional extra headers required by the provider (e.g. session or client headers). */
  headers?: () => Record<string, string>;
  /** Request body encoding (RFC 8628 default is `application/x-www-form-urlencoded`). */
  encoding?: 'form' | 'json';
  /** Optional extra parameters merged into the device authorization request body. */
  extraDeviceParams?: Record<string, unknown>;
  /** Optional extra parameters merged into the token exchange/refresh request body. */
  extraTokenParams?: Record<string, unknown>;
  /** Override parsing if a provider returns non-standard device authorization fields. */
  parseDeviceResponse?: (json: unknown, now: number) => DeviceAuthorization;
  /** Override parsing if a provider returns non-standard token fields. */
  parseTokenResponse?: (json: unknown, now: number) => OAuthTokenResult;
  /** Optional hook to fetch a display account label (e.g. email) after token exchange. */
  resolveAccount?: (accessToken: string, fetchFn: typeof fetch, signal?: AbortSignal) => Promise<string | undefined>;
}

export class DeviceAuthError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number
  ) {
    super(message);
  }

  get invalidGrant() {
    return this.code === 'invalid_grant' || this.status === 401 || this.status === 403;
  }
}

export function isSafeAuthUrl(raw: string): boolean {
  try {
    const u = new URL(raw);

    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

function encodeBody(params: Record<string, unknown>, encoding: 'form' | 'json'): { body: string; contentType: string } {
  if (encoding === 'json') {
    return { body: JSON.stringify(params), contentType: 'application/json' };
  }

  const entries = Object.entries(params).map(([k, v]) => [k, String(v)]);

  return {
    body: new URLSearchParams(entries).toString(),
    contentType: 'application/x-www-form-urlencoded'
  };
}

function defaultParseDeviceResponse(json: unknown, now = Date.now()): DeviceAuthorization {
  const data = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const deviceCode = typeof data.device_code === 'string' ? data.device_code : '';
  const userCode = typeof data.user_code === 'string' ? data.user_code : '';
  const verificationUriComplete = typeof data.verification_uri_complete === 'string' ? data.verification_uri_complete : undefined;
  const rawUri = typeof data.verification_uri === 'string' ? data.verification_uri : '';
  const verificationUri =
    rawUri ||
    (verificationUriComplete && isSafeAuthUrl(verificationUriComplete)
      ? `${new URL(verificationUriComplete).origin}${new URL(verificationUriComplete).pathname}`
      : '');
  const expiresIn = typeof data.expires_in === 'number' && Number.isFinite(data.expires_in) && data.expires_in > 0 ? data.expires_in : 600;
  const interval = typeof data.interval === 'number' && Number.isFinite(data.interval) && data.interval > 0 ? data.interval : 5;

  if (!deviceCode || !userCode || !verificationUri) {
    throw new DeviceAuthError(copy.system.auth.incompleteDevice);
  }

  if (!isSafeAuthUrl(verificationUri)) {
    throw new DeviceAuthError(copy.system.auth.unsafeVerification);
  }

  if (verificationUriComplete && !isSafeAuthUrl(verificationUriComplete)) {
    throw new DeviceAuthError(copy.system.auth.unsafeVerification);
  }

  return {
    deviceCode,
    userCode,
    verificationUri,
    ...(verificationUriComplete ? { verificationUriComplete } : {}),
    expiresAt: Math.round(now + expiresIn * 1000),
    intervalMs: Math.round(interval * 1000)
  };
}

function defaultParseTokenResponse(json: unknown, now = Date.now()): OAuthTokenResult {
  const data = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const accessToken = typeof data.access_token === 'string' ? data.access_token : '';
  if (!accessToken) {
    throw new DeviceAuthError(copy.system.auth.noToken);
  }

  const refreshToken = typeof data.refresh_token === 'string' && data.refresh_token ? data.refresh_token : undefined;
  const expiresIn = typeof data.expires_in === 'number' && Number.isFinite(data.expires_in) && data.expires_in > 0 ? data.expires_in : undefined;
  const scope = typeof data.scope === 'string' && data.scope ? data.scope : undefined;
  const account = typeof data.account === 'string' && data.account ? data.account : typeof data.email === 'string' && data.email ? data.email : undefined;

  return {
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    ...(expiresIn !== undefined ? { expiresAt: Math.round(now + expiresIn * 1000) } : {}),
    ...(scope ? { scope } : {}),
    ...(account ? { account } : {})
  };
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DeviceAuthError(copy.system.auth.cancelled, 'cancelled'));
  }

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DeviceAuthError(copy.system.auth.cancelled, 'cancelled'));
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Step 1 of RFC 8628: requests a device code and user verification code. */
export async function startDeviceAuth(cfg: DeviceCodeFlowConfig, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<DeviceAuthorization> {
  const encoding = cfg.encoding ?? 'form';
  const params: Record<string, unknown> = {
    client_id: cfg.clientId,
    ...(cfg.scope ? { scope: cfg.scope } : {}),
    ...(cfg.extraDeviceParams ?? {})
  };
  const { body, contentType } = encodeBody(params, encoding);
  let res: Response;
  try {
    res = await fetchFn(cfg.deviceAuthorizationUrl, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': contentType,
        ...(cfg.headers?.() ?? {})
      },
      body,
      signal: AbortSignal.timeout(15_000)
    });
  } catch (err) {
    throw new DeviceAuthError(copy.system.auth.unreachable(new URL(cfg.deviceAuthorizationUrl).host, err instanceof Error ? err.message : '').trim());
  }

  let json: Record<string, unknown> = {};
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    if (!res.ok) {
      throw new DeviceAuthError(copy.system.auth.deviceFailed(res.status), undefined, res.status);
    }

    throw new DeviceAuthError(copy.system.auth.unreadable);
  }

  if (!res.ok) {
    const code = typeof json.error === 'string' ? json.error : undefined;
    const desc = typeof json.error_description === 'string' ? json.error_description : copy.system.auth.deviceFailed(res.status);
    throw new DeviceAuthError(desc, code, res.status);
  }

  return (cfg.parseDeviceResponse ?? defaultParseDeviceResponse)(json, now);
}

export interface PollOptions {
  fetch?: typeof fetch;
  signal?: AbortSignal;
  now?: () => number;
  /** Override sleep implementation for deterministic tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Step 2 of RFC 8628: polls the token endpoint until authorized, denied, expired, or cancelled. */
export async function pollDeviceToken(cfg: DeviceCodeFlowConfig, auth: DeviceAuthorization, opts: PollOptions = {}): Promise<OAuthTokenResult> {
  const fetchFn = opts.fetch ?? fetch;
  const nowFn = opts.now ?? Date.now;
  const sleepFn = opts.sleep ?? wait;
  const encoding = cfg.encoding ?? 'form';
  let intervalMs = auth.intervalMs;

  while (true) {
    if (opts.signal?.aborted) {
      throw new DeviceAuthError(copy.system.auth.cancelled, 'cancelled');
    }

    if (nowFn() >= auth.expiresAt) {
      throw new DeviceAuthError(copy.system.auth.expired, 'expired_token');
    }

    await sleepFn(intervalMs, opts.signal);
    if (opts.signal?.aborted) {
      throw new DeviceAuthError(copy.system.auth.cancelled, 'cancelled');
    }

    if (nowFn() >= auth.expiresAt) {
      throw new DeviceAuthError(copy.system.auth.expired, 'expired_token');
    }

    const params: Record<string, unknown> = {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      device_code: auth.deviceCode,
      client_id: cfg.clientId,
      ...(cfg.extraTokenParams ?? {})
    };
    const { body, contentType } = encodeBody(params, encoding);
    let res: Response;
    try {
      res = await fetchFn(cfg.tokenUrl, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': contentType,
          ...(cfg.headers?.() ?? {})
        },
        body,
        signal: opts.signal
      });
    } catch (err) {
      if (opts.signal?.aborted) {
        throw new DeviceAuthError(copy.system.auth.cancelled, 'cancelled');
      }

      throw new DeviceAuthError(copy.system.auth.unreachable(new URL(cfg.tokenUrl).host, err instanceof Error ? err.message : '').trim());
    }

    let json: Record<string, unknown> = {};
    try {
      json = (await res.json()) as Record<string, unknown>;
    } catch {
      if (!res.ok) {
        throw new DeviceAuthError(copy.system.auth.tokenFailed(res.status), undefined, res.status);
      }

      throw new DeviceAuthError(copy.system.auth.unreadableToken);
    }

    if (res.ok && !json.error) {
      const parsed = (cfg.parseTokenResponse ?? defaultParseTokenResponse)(json, nowFn());
      if (!parsed.account && cfg.resolveAccount) {
        try {
          const account = await cfg.resolveAccount(parsed.accessToken, fetchFn, opts.signal);
          if (account) {
            return { ...parsed, account };
          }
        } catch {
          /* account label lookup is best-effort */
        }
      }

      return parsed;
    }

    const code = typeof json.error === 'string' ? json.error : undefined;
    if (code === 'authorization_pending') {
      continue;
    }

    if (code === 'slow_down') {
      intervalMs += 5_000;
      continue;
    }

    if (code === 'access_denied') {
      throw new DeviceAuthError(copy.system.auth.denied, 'access_denied', res.status);
    }

    if (code === 'expired_token') {
      throw new DeviceAuthError(copy.system.auth.expired, 'expired_token', res.status);
    }

    const desc =
      typeof json.error_description === 'string' ? json.error_description : code ? copy.system.auth.failed(code) : copy.system.auth.tokenFailed(res.status);
    throw new DeviceAuthError(desc, code, res.status);
  }
}

/** Exchanges a refresh token for a new access token (and optional rotated refresh token). */
export async function refreshAccessToken(
  cfg: DeviceCodeFlowConfig,
  refreshToken: string,
  fetchFn: typeof fetch = fetch,
  now = Date.now()
): Promise<OAuthTokenResult> {
  const encoding = cfg.encoding ?? 'form';
  const params: Record<string, unknown> = {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: cfg.clientId,
    ...(cfg.extraTokenParams ?? {})
  };
  const { body, contentType } = encodeBody(params, encoding);
  let res: Response;
  try {
    res = await fetchFn(cfg.tokenUrl, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': contentType,
        ...(cfg.headers?.() ?? {})
      },
      body,
      signal: AbortSignal.timeout(15_000)
    });
  } catch (err) {
    throw new DeviceAuthError(copy.system.auth.unreachable(new URL(cfg.tokenUrl).host, err instanceof Error ? err.message : '').trim());
  }

  let json: Record<string, unknown> = {};
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    if (!res.ok) {
      throw new DeviceAuthError(copy.system.auth.refreshFailed(res.status), undefined, res.status);
    }

    throw new DeviceAuthError(copy.system.auth.unreadableRefresh);
  }

  if (!res.ok || json.error) {
    const code = typeof json.error === 'string' ? json.error : undefined;
    const desc =
      typeof json.error_description === 'string'
        ? json.error_description
        : code
          ? copy.system.auth.refreshFailed(code)
          : copy.system.auth.refreshFailed(res.status);
    throw new DeviceAuthError(desc, code, res.status);
  }

  const result = (cfg.parseTokenResponse ?? defaultParseTokenResponse)(json, now);

  return {
    ...result,
    refreshToken: result.refreshToken ?? refreshToken
  };
}
