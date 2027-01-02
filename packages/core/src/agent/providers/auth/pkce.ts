import { copy } from '@mempengy/themes/active';
import { renderOAuthPage } from '../../../oauth-page';
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { OAuthRegistration } from '../../../settings/secrets';
import { asRecord, DeviceAuthError, isSafeAuthUrl, postAuthRequest, readAuthReply, readText, toTokenResult, type OAuthTokenResult } from './device-code';

export interface PkcePair {
  verifier: string;
  challenge: string;
  method: 'S256';
}

/**
 * Declarative configuration for an OAuth Authorization Code + PKCE flow
 * using a loopback callback (`http://127.0.0.1:<port>/callback`).
 */
/** What a provider's own sign-in steps are given. */
export interface PkceHookContext {
  providerId: string;
  /** What this install was issued at an earlier sign-in, if anything. */
  registration: OAuthRegistration | undefined;
  saveRegistration: (registration: OAuthRegistration) => void;
  fetchFn: typeof fetch;
  signal?: AbortSignal;
}

/** The start of one sign-in: which client id to use and what else the authorize URL carries. */
export interface PkceBegin {
  clientId: string;
  params: Record<string, string>;
  /** Handed back to `complete`, so per-attempt secrets such as a nonce stay out of module state. */
  attempt: unknown;
}

export interface PkceCompleteInput {
  code: string;
  verifier: string;
  callbackUrl: string;
  callbackParams: URLSearchParams;
  attempt: unknown;
}

/** For providers whose sign-in has steps the standard flow lacks: registering a client, checking an identity token. */
export interface PkceFlowHooks {
  begin: (context: PkceHookContext) => PkceBegin;
  complete: (context: PkceHookContext, input: PkceCompleteInput) => Promise<OAuthTokenResult>;
}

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
  /** Path the browser returns to on the loopback server (default: `/callback`). */
  callbackPath?: string;
  /** Added to the authorize URL as they are. */
  extraAuthorizeParams?: Record<string, string>;
  /** Added to the code exchange as they are, such as a confidential client's `client_secret`. */
  extraTokenParams?: Record<string, string>;
  /** Replaces the client id, the extra authorize parameters and the code exchange. */
  hooks?: PkceFlowHooks;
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

  for (const [name, value] of Object.entries(cfg.extraAuthorizeParams ?? {})) {
    url.searchParams.set(name, value);
  }

  return url.href;
}

const CALLBACK_PAGE = (title: string, body: string, isOk: boolean) => renderOAuthPage(title, body, isOk);

export interface PkceCallbackListener {
  callbackUrl: string;
  result: Promise<string>;
  /** Everything the browser sent back, available once `result` has resolved. */
  callbackParams: () => URLSearchParams;
  cancel: () => void;
  close: () => void;
}

interface CallbackHandlers {
  expectedState?: string;
  callbackPath: string;
  onParams: (params: URLSearchParams) => void;
  close: () => void;
  resolve: (code: string) => void;
  reject: (err: Error) => void;
}

/** Answers the browser's redirect, and settles the sign-in with the code it brought. */
function answerCallback(req: IncomingMessage, response: ServerResponse, handlers: CallbackHandlers): void {
  const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (requestUrl.pathname !== handlers.callbackPath) {
    response.writeHead(404).end();

    return;
  }

  const send = (status: number, title: string, body: string) => {
    response.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }).end(CALLBACK_PAGE(title, body, status < 400));
  };

  if (handlers.expectedState && requestUrl.searchParams.get('state') !== handlers.expectedState) {
    send(400, copy.system.auth.page.failed, copy.system.auth.page.mismatch);

    return;
  }

  const err = requestUrl.searchParams.get('error');
  const code = requestUrl.searchParams.get('code');
  if (err || !code) {
    send(400, copy.system.auth.page.failed, err ? copy.system.auth.page.providerReturned(err.replace(/[<>&]/g, '')) : copy.system.auth.page.noAuthCode);
    handlers.close();
    handlers.reject(new DeviceAuthError(err ? copy.system.auth.refused(err) : copy.system.auth.noAuthCodeReturned, err ?? undefined));

    return;
  }

  send(200, copy.system.auth.page.signedIn, copy.system.auth.page.close);
  handlers.onParams(requestUrl.searchParams);
  handlers.close();
  handlers.resolve(code);
}

/**
 * Starts a temporary loopback HTTP server on `127.0.0.1` (ephemeral port `0`)
 * waiting for `?code=...`. Accepts only requests to `/callback` and matching `state` when enabled.
 */
export async function listenForPkceCallback(
  opts: { expectedState?: string; timeoutMs?: number; port?: number; callbackPath?: string } = {}
): Promise<PkceCallbackListener> {
  const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
  const port = opts.port ?? 0;
  const callbackPath = opts.callbackPath ?? '/callback';
  let callbackParams = new URLSearchParams();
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

    server = createServer((req, response) =>
      answerCallback(req, response, {
        expectedState: opts.expectedState,
        callbackPath,
        onParams: (params) => {
          callbackParams = params;
        },
        close,
        resolve,
        reject
      })
    );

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

  const callbackUrl = `http://127.0.0.1:${addr.port}${callbackPath}`;
  const cancel = () => {
    abort(new DeviceAuthError(copy.system.auth.cancelled, 'cancelled'));
    close();
  };

  return { callbackUrl, result, callbackParams: () => callbackParams, cancel, close };
}

function defaultParseExchangeResponse(json: unknown, now = Date.now()): OAuthTokenResult {
  const body = asRecord(json);
  const accessToken = readText(body.access_token) ?? readText(body.key);
  if (!accessToken) {
    throw new DeviceAuthError(copy.system.auth.noKey);
  }

  return toTokenResult(body, accessToken, readText(body.account) ?? readText(body.email) ?? readText(body.user_id), now);
}

/** Exchanges an authorization code + PKCE verifier for an OAuth token or API key. */
export async function exchangePkceCode(
  cfg: PkceFlowConfig,
  code: string,
  verifier: string,
  { callbackUrl, fetchFn = fetch, signal, now = Date.now() }: { callbackUrl: string; fetchFn?: typeof fetch; signal?: AbortSignal; now?: number }
): Promise<OAuthTokenResult> {
  const encoding = cfg.encoding ?? 'json';
  const params: Record<string, string> = {
    code,
    code_verifier: verifier,
    code_challenge_method: 'S256',
    ...(cfg.clientId ? { client_id: cfg.clientId } : {}),
    ...((cfg.callbackParam ?? 'redirect_uri') === 'redirect_uri' ? { grant_type: 'authorization_code', redirect_uri: callbackUrl } : {}),
    ...(cfg.extraTokenParams ?? {})
  };
  const body = encoding === 'json' ? JSON.stringify(params) : new URLSearchParams(params).toString();
  const contentType = encoding === 'json' ? 'application/json' : 'application/x-www-form-urlencoded';

  const response = await postAuthRequest(fetchFn, { url: cfg.tokenUrl, body, contentType, headers: cfg.headers, signal }, signal);
  const json = await readAuthReply(response, copy.system.auth.exchangeFailed(response.status), copy.system.auth.unreadable);

  if (!response.ok || json.error) {
    const errCode = typeof json.error === 'string' ? json.error : undefined;
    const fallback = errCode ? copy.system.auth.failed(errCode) : copy.system.auth.exchangeFailed(response.status);
    const described = [json.error_description, json.message].find((value) => typeof value === 'string') as string | undefined;
    const desc = described ?? fallback;
    throw new DeviceAuthError(desc, errCode, response.status);
  }

  return (cfg.parseExchangeResponse ?? defaultParseExchangeResponse)(json, now);
}
