import { copy } from '@mempengy/themes/active';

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
  /** The client id the provider issued to this app, for providers that register one per install. */
  clientId?: string;
  idToken?: string;
  /** The provider's stable id for the signed-in person. */
  subject?: string;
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

const DEAD_REFRESH_CODES = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused'
]);

export class DeviceAuthError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number
  ) {
    super(message);
  }

  get invalidGrant() {
    return this.code !== undefined && DEAD_REFRESH_CODES.has(this.code) ? true : this.status === 401 || this.status === 403;
  }
}

export function isSafeAuthUrl(raw: string): boolean {
  try {
    const url = new URL(raw);

    return url.protocol === 'https:';
  } catch {
    return false;
  }
}

function encodeBody(params: Record<string, unknown>, encoding: 'form' | 'json'): { body: string; contentType: string } {
  if (encoding === 'json') {
    return { body: JSON.stringify(params), contentType: 'application/json' };
  }

  const entries = Object.entries(params).map(([key, value]) => [key, String(value)]);

  return {
    body: new URLSearchParams(entries).toString(),
    contentType: 'application/x-www-form-urlencoded'
  };
}

export const asRecord = (json: unknown) => (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;

export const readText = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

export const readPositive = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined);

/** The parts of a token answer that every provider names the same way. */
export function toTokenResult(body: Record<string, unknown>, accessToken: string, account: string | undefined, now: number): OAuthTokenResult {
  const refreshToken = readText(body.refresh_token);
  const expiresIn = readPositive(body.expires_in);
  const scope = readText(body.scope);

  return {
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    ...(expiresIn !== undefined ? { expiresAt: Math.round(now + expiresIn * 1000) } : {}),
    ...(scope ? { scope } : {}),
    ...(account ? { account } : {})
  };
}

interface TokenRequest {
  url: string;
  body: string;
  contentType: string;
  headers?: () => Record<string, string>;
  signal?: AbortSignal;
}

/** Posts to an auth server. A failure to reach it is reported as such, or as a cancel when the user's signal fired. */
export async function postAuthRequest(fetchFn: typeof fetch, request: TokenRequest, cancelSignal?: AbortSignal): Promise<Response> {
  try {
    return await fetchFn(request.url, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': request.contentType,
        ...(request.headers?.() ?? {})
      },
      body: request.body,
      signal: request.signal
    });
  } catch (err) {
    if (cancelSignal?.aborted) {
      throw new DeviceAuthError(copy.system.auth.cancelled, 'cancelled');
    }

    throw new DeviceAuthError(copy.system.auth.unreachable(new URL(request.url).host, err instanceof Error ? err.message : '').trim());
  }
}

/** The answer as JSON. One that is not JSON is reported by its status when that says it failed. */
export async function readAuthReply(response: Response, failed: string, unreadable: string): Promise<Record<string, unknown>> {
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    if (!response.ok) {
      throw new DeviceAuthError(failed, undefined, response.status);
    }

    throw new DeviceAuthError(unreadable);
  }
}

const originAndPath = (address: string) => {
  const url = new URL(address);

  return `${url.origin}${url.pathname}`;
};

function defaultParseDeviceResponse(json: unknown, now = Date.now()): DeviceAuthorization {
  const body = asRecord(json);
  const deviceCode = readText(body.device_code);
  const userCode = readText(body.user_code);
  const verificationUriComplete = readText(body.verification_uri_complete);
  const derivedUri = verificationUriComplete && isSafeAuthUrl(verificationUriComplete) ? originAndPath(verificationUriComplete) : '';
  const verificationUri = readText(body.verification_uri) || derivedUri;
  const expiresIn = readPositive(body.expires_in) ?? 600;
  const interval = readPositive(body.interval) ?? 5;

  if (!deviceCode || !userCode || !verificationUri) {
    throw new DeviceAuthError(copy.system.auth.incompleteDevice);
  }

  if (!isSafeAuthUrl(verificationUri) || (verificationUriComplete && !isSafeAuthUrl(verificationUriComplete))) {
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
  const body = asRecord(json);
  const accessToken = readText(body.access_token);
  if (!accessToken) {
    throw new DeviceAuthError(copy.system.auth.noToken);
  }

  return toTokenResult(body, accessToken, readText(body.account) ?? readText(body.email), now);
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
  const request = { url: cfg.deviceAuthorizationUrl, ...encodeBody(params, encoding), headers: cfg.headers, signal: AbortSignal.timeout(15_000) };
  const response = await postAuthRequest(fetchFn, request);
  const json = await readAuthReply(response, copy.system.auth.deviceFailed(response.status), copy.system.auth.unreadable);
  if (!response.ok) {
    const code = typeof json.error === 'string' ? json.error : undefined;
    const desc = typeof json.error_description === 'string' ? json.error_description : copy.system.auth.deviceFailed(response.status);
    throw new DeviceAuthError(desc, code, response.status);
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

/** Stops the polling when the user cancelled or the code ran out. */
function assertStillWaiting(signal: AbortSignal | undefined, now: number, expiresAt: number): void {
  if (signal?.aborted) {
    throw new DeviceAuthError(copy.system.auth.cancelled, 'cancelled');
  }

  if (now >= expiresAt) {
    throw new DeviceAuthError(copy.system.auth.expired, 'expired_token');
  }
}

/** Why the server refused to hand out a token, for an answer that ends the polling. */
function pollFailure(code: string | undefined, json: Record<string, unknown>, status: number): DeviceAuthError {
  if (code === 'access_denied') {
    return new DeviceAuthError(copy.system.auth.denied, 'access_denied', status);
  }

  if (code === 'expired_token') {
    return new DeviceAuthError(copy.system.auth.expired, 'expired_token', status);
  }

  const fallback = code ? copy.system.auth.failed(code) : copy.system.auth.tokenFailed(status);
  const desc = typeof json.error_description === 'string' ? json.error_description : fallback;

  return new DeviceAuthError(desc, code, status);
}

/** Adds the account's name to the tokens where the provider has to be asked for it. */
async function withAccountLabel(cfg: DeviceCodeFlowConfig, tokens: OAuthTokenResult, fetchFn: typeof fetch, signal?: AbortSignal): Promise<OAuthTokenResult> {
  if (tokens.account || !cfg.resolveAccount) {
    return tokens;
  }

  try {
    const account = await cfg.resolveAccount(tokens.accessToken, fetchFn, signal);

    return account ? { ...tokens, account } : tokens;
  } catch {
    return tokens; /* account label lookup is best-effort */
  }
}

export type DeviceTokenPollResult = { status: 'authorized'; tokens: OAuthTokenResult } | { status: 'pending'; slowDown?: true };

/** Performs one RFC 8628 token poll attempt. Throws `DeviceAuthError` on terminal failure (denied, expired, error). */
export async function pollDeviceTokenOnce(
  config: DeviceCodeFlowConfig,
  deviceCode: string,
  options: Pick<PollOptions, 'fetch' | 'signal' | 'now'> = {}
): Promise<DeviceTokenPollResult> {
  const fetchFn = options.fetch ?? fetch;
  const nowFn = options.now ?? Date.now;
  const encoding = config.encoding ?? 'form';
  const params: Record<string, unknown> = {
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    device_code: deviceCode,
    client_id: config.clientId,
    ...(config.extraTokenParams ?? {})
  };
  const request = { url: config.tokenUrl, ...encodeBody(params, encoding), headers: config.headers, signal: options.signal };
  const response = await postAuthRequest(fetchFn, request, options.signal);
  const json = await readAuthReply(response, copy.system.auth.tokenFailed(response.status), copy.system.auth.unreadableToken);
  if (response.ok && !json.error) {
    const tokens = await withAccountLabel(config, (config.parseTokenResponse ?? defaultParseTokenResponse)(json, nowFn()), fetchFn, options.signal);

    return { status: 'authorized', tokens };
  }

  const code = typeof json.error === 'string' ? json.error : undefined;
  if (code === 'slow_down') {
    return { status: 'pending', slowDown: true };
  }

  if (code === 'authorization_pending') {
    return { status: 'pending' };
  }

  throw pollFailure(code, json, response.status);
}

/** Step 2 of RFC 8628: polls the token endpoint until authorized, denied, expired, or cancelled. */
export async function pollDeviceToken(config: DeviceCodeFlowConfig, auth: DeviceAuthorization, options: PollOptions = {}): Promise<OAuthTokenResult> {
  const nowFn = options.now ?? Date.now;
  const sleepFn = options.sleep ?? wait;
  let intervalMs = auth.intervalMs;

  while (true) {
    assertStillWaiting(options.signal, nowFn(), auth.expiresAt);
    await sleepFn(intervalMs, options.signal);
    assertStillWaiting(options.signal, nowFn(), auth.expiresAt);

    const step = await pollDeviceTokenOnce(config, auth.deviceCode, options);
    if (step.status === 'authorized') {
      return step.tokens;
    }

    if (step.slowDown) {
      intervalMs += 5_000;
    }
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
  const request = { url: cfg.tokenUrl, ...encodeBody(params, encoding), headers: cfg.headers, signal: AbortSignal.timeout(15_000) };
  const response = await postAuthRequest(fetchFn, request);
  const json = await readAuthReply(response, copy.system.auth.refreshFailed(response.status), copy.system.auth.unreadableRefresh);

  if (!response.ok || json.error) {
    const code = typeof json.error === 'string' ? json.error : undefined;
    const fallback = copy.system.auth.refreshFailed(code || response.status);
    const desc = typeof json.error_description === 'string' ? json.error_description : fallback;
    throw new DeviceAuthError(desc, code, response.status);
  }

  const result = (cfg.parseTokenResponse ?? defaultParseTokenResponse)(json, now);

  return {
    ...result,
    refreshToken: result.refreshToken ?? refreshToken
  };
}
