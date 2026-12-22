import { copy, theme } from '../../../../themes/active';
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { DeviceAuthError, isSafeAuthUrl, type OAuthTokenResult } from './device-code';

export interface PkcePair {
  verifier: string;
  challenge: string;
  method: 'S256';
}

/**
 * Declarative configuration for an OAuth Authorization Code + PKCE flow
 * using a loopback callback (`http://127.0.0.1:<port>/callback`).
 */
export interface PkceFlowConfig {
  /** Base authorization URL opened in the user's browser. */
  authorizeUrl: string;
  /** Token / key exchange endpoint (`POST`). */
  tokenUrl: string;
  /** Query parameter name used to pass the callback URL (OpenRouter uses `callback_url`; standard OAuth uses `redirect_uri`). */
  callbackParam?: string;
  /** Optional `client_id` query parameter and exchange field. */
  clientId?: string;
  /** Optional OAuth scope. */
  scope?: string;
  /** Whether to include a random `state` parameter for CSRF verification (default: true). */
  useState?: boolean;
  /** Callback timeout in ms (default: 5 minutes). */
  timeoutMs?: number;
  /** Extra headers sent on the exchange request. */
  headers?: () => Record<string, string>;
  /** Request body encoding for code exchange (default: `json`). */
  encoding?: 'json' | 'form';
  /** Optional override for parsing the exchange response. */
  parseExchangeResponse?: (json: unknown, now: number) => OAuthTokenResult;
}

/** Generates a cryptographically random PKCE verifier and its S256 base64url challenge. */
export function generatePkcePair(): PkcePair {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');

  return { verifier, challenge, method: 'S256' };
}

/** Builds the HTTPS authorization URL for the user's browser. */
export function buildPkceAuthorizeUrl(cfg: PkceFlowConfig, callbackUrl: string, challenge: string, state?: string): string {
  const url = new URL(cfg.authorizeUrl);
  if (!isSafeAuthUrl(url.href)) {
    throw new DeviceAuthError(copy.system.auth.httpsOnly);
  }

  url.searchParams.set(cfg.callbackParam ?? 'redirect_uri', callbackUrl);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  if (cfg.clientId) {
    url.searchParams.set('client_id', cfg.clientId);
  }

  if (cfg.scope) {
    url.searchParams.set('scope', cfg.scope);
  }

  if (state) {
    url.searchParams.set('state', state);
  }

  return url.href;
}

const CALLBACK_PAGE = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:15px -apple-system,system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;color:${theme.colors.signInText}"><div style="text-align:center"><h2>${title}</h2><p>${body}</p></div></body>`;

export interface PkceCallbackListener {
  callbackUrl: string;
  result: Promise<string>;
  cancel: () => void;
  close: () => void;
}

/**
 * Starts a temporary loopback HTTP server on `127.0.0.1` (ephemeral port `0`)
 * waiting for `?code=...`. Accepts only requests to `/callback` and matching `state` when enabled.
 */
export async function listenForPkceCallback(opts: { expectedState?: string; timeoutMs?: number; port?: number } = {}): Promise<PkceCallbackListener> {
  const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
  const port = opts.port ?? 0;
  let server: Server | undefined;
  let timer: NodeJS.Timeout | undefined;

  const close = () => {
    clearTimeout(timer);
    server?.close();
    server?.closeAllConnections?.();
  };

  let abort: (err: Error) => void = () => {};
  const result = new Promise<string>((resolve, reject) => {
    abort = reject;
    timer = setTimeout(() => {
      close();
      reject(new DeviceAuthError(copy.system.auth.timedOut, 'expired_token'));
    }, timeoutMs);

    server = createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (u.pathname !== '/callback') {
        res.writeHead(404).end();

        return;
      }

      const send = (status: number, title: string, body: string) => {
        res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }).end(CALLBACK_PAGE(title, body));
      };

      if (opts.expectedState && u.searchParams.get('state') !== opts.expectedState) {
        send(400, copy.system.auth.page.failed, copy.system.auth.page.mismatch);

        return;
      }

      const err = u.searchParams.get('error');
      const code = u.searchParams.get('code');
      if (err || !code) {
        send(400, copy.system.auth.page.failed, err ? copy.system.auth.page.providerReturned(err.replace(/[<>&]/g, '')) : copy.system.auth.page.noAuthCode);
        close();
        reject(new DeviceAuthError(err ? copy.system.auth.refused(err) : copy.system.auth.noAuthCodeReturned, err ?? undefined));

        return;
      }

      send(200, copy.system.auth.page.signedIn, copy.system.auth.page.close);
      close();
      resolve(code);
    });

    server.once('error', (err) => {
      clearTimeout(timer);
      reject(new DeviceAuthError(copy.system.auth.callbackFailed(err.message)));
    });
  });
  // Prevent unhandled rejection if caller cancels or awaits later.
  result.catch(() => {});

  await new Promise<void>((resolve, reject) => {
    server!.once('error', reject);
    server!.listen(port, '127.0.0.1', () => {
      server!.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server!.address();
  if (!addr || typeof addr === 'string') {
    close();
    throw new DeviceAuthError(copy.system.auth.noPort);
  }

  const callbackUrl = `http://127.0.0.1:${addr.port}/callback`;
  const cancel = () => {
    abort(new DeviceAuthError(copy.system.auth.cancelled, 'cancelled'));
    close();
  };

  return { callbackUrl, result, cancel, close };
}

function defaultParseExchangeResponse(json: unknown, now = Date.now()): OAuthTokenResult {
  const data = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const accessToken = typeof data.access_token === 'string' && data.access_token ? data.access_token : typeof data.key === 'string' && data.key ? data.key : '';
  if (!accessToken) {
    throw new DeviceAuthError(copy.system.auth.noKey);
  }

  const refreshToken = typeof data.refresh_token === 'string' && data.refresh_token ? data.refresh_token : undefined;
  const expiresIn = typeof data.expires_in === 'number' && Number.isFinite(data.expires_in) && data.expires_in > 0 ? data.expires_in : undefined;
  const scope = typeof data.scope === 'string' && data.scope ? data.scope : undefined;
  const account =
    typeof data.account === 'string' && data.account
      ? data.account
      : typeof data.email === 'string' && data.email
        ? data.email
        : typeof data.user_id === 'string' && data.user_id
          ? data.user_id
          : undefined;

  return {
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    ...(expiresIn !== undefined ? { expiresAt: Math.round(now + expiresIn * 1000) } : {}),
    ...(scope ? { scope } : {}),
    ...(account ? { account } : {})
  };
}

/** Exchanges an authorization code + PKCE verifier for an OAuth token or API key. */
export async function exchangePkceCode(
  cfg: PkceFlowConfig,
  code: string,
  verifier: string,
  callbackUrl: string,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
  now = Date.now()
): Promise<OAuthTokenResult> {
  const encoding = cfg.encoding ?? 'json';
  const params: Record<string, string> = {
    code,
    code_verifier: verifier,
    code_challenge_method: 'S256',
    ...(cfg.clientId ? { client_id: cfg.clientId } : {}),
    ...((cfg.callbackParam ?? 'redirect_uri') === 'redirect_uri' ? { grant_type: 'authorization_code', redirect_uri: callbackUrl } : {})
  };
  const body = encoding === 'json' ? JSON.stringify(params) : new URLSearchParams(params).toString();
  const contentType = encoding === 'json' ? 'application/json' : 'application/x-www-form-urlencoded';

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
      signal
    });
  } catch (err) {
    if (signal?.aborted) {
      throw new DeviceAuthError(copy.system.auth.cancelled, 'cancelled');
    }

    throw new DeviceAuthError(copy.system.auth.unreachable(new URL(cfg.tokenUrl).host, err instanceof Error ? err.message : '').trim());
  }

  let json: Record<string, unknown> = {};
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    if (!res.ok) {
      throw new DeviceAuthError(copy.system.auth.exchangeFailed(res.status), undefined, res.status);
    }

    throw new DeviceAuthError(copy.system.auth.unreadable);
  }

  if (!res.ok || json.error) {
    const errCode = typeof json.error === 'string' ? json.error : undefined;
    const desc =
      typeof json.error_description === 'string'
        ? json.error_description
        : typeof json.message === 'string'
          ? json.message
          : errCode
            ? copy.system.auth.failed(errCode)
            : copy.system.auth.exchangeFailed(res.status);
    throw new DeviceAuthError(desc, errCode, res.status);
  }

  return (cfg.parseExchangeResponse ?? defaultParseExchangeResponse)(json, now);
}
