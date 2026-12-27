import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { formatSessionCookie, isSecureRequest, readCookie } from '../auth';
import type { HubAuth } from './hub-auth';
import { SignInFailure } from './hub-auth';
import { renderCredentialsForm, renderError, renderProviderList } from './pages';
import { sanitizeReturnTo } from './return-to';

export const LOGIN_COOKIE_NAME = 'pengy_login';
export const CSRF_COOKIE_NAME = 'pengy_csrf';
const MAX_FORM_BYTES = 16 * 1024;

/** What the routes borrow from the HTTP server, so this file has no import cycle with it. */
export interface HubRouteContext {
  hub: HubAuth;
  sendJson(response: ServerResponse, status: number, body: unknown, headers?: Record<string, string>): void;
  readBody(request: IncomingMessage, maxBytes: number): Promise<Buffer>;
  /** True when there is no `Origin` header or it names this host. */
  isSameOrigin(request: IncomingMessage): boolean;
}

function cookie(name: string, value: string, request: IncomingMessage, options: { sameSite: 'Lax' | 'None' | 'Strict'; maxAge: number }): string {
  const secure = isSecureRequest(request);
  // A SAML response is a cross-site POST, which a Lax cookie would not travel with. `None` needs `Secure`, so plain-HTTP development falls back to Lax.
  const sameSite = options.sameSite === 'None' && !secure ? 'Lax' : options.sameSite;

  return [
    `${name}=${encodeURIComponent(value)}`,
    'HttpOnly',
    `SameSite=${sameSite}`,
    'Path=/',
    `Max-Age=${options.maxAge}`,
    ...(secure ? ['Secure'] : [])
  ].join('; ');
}

function clientKeyOf(request: IncomingMessage): string {
  const peer = request.socket.remoteAddress ?? 'unknown';
  const forwarded = request.headers['x-forwarded-for'];
  // Forwarded addresses are believed only from a proxy on this machine.
  if (['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer) && typeof forwarded === 'string') {
    return forwarded.split(',')[0].trim() || peer;
  }

  return peer;
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);

  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function statusOf(failure: SignInFailure): number {
  switch (failure.kind) {
    case 'throttled': {
      return 429;
    }

    case 'unavailable': {
      return 503;
    }

    case 'denied':
    case 'attribute': {
      return 403;
    }

    case 'unknown': {
      return 404;
    }

    default: {
      return 401;
    }
  }
}

function sendHtml(response: ServerResponse, status: number, body: string, headers: Record<string, string | string[]> = {}): void {
  const page = Buffer.from(body);
  response.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': page.byteLength,
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff',
    ...headers
  });
  response.end(page);
}

function redirect(response: ServerResponse, location: string, cookies: string[] = []): void {
  response.writeHead(302, { location, 'cache-control': 'no-store', ...(cookies.length ? { 'set-cookie': cookies } : {}) });
  response.end();
}

async function readFields(context: HubRouteContext, request: IncomingMessage): Promise<{ fields: Record<string, string>; isJson: boolean }> {
  const body = await context.readBody(request, MAX_FORM_BYTES);
  const raw = body.toString('utf8');
  const isJson = (request.headers['content-type'] ?? '').startsWith('application/json');
  if (isJson) {
    const parsed = JSON.parse(raw) as unknown;
    const entries = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.entries(parsed) : [];

    return { fields: Object.fromEntries(entries.filter(([, value]) => typeof value === 'string')) as Record<string, string>, isJson };
  }

  return { fields: Object.fromEntries(new URLSearchParams(raw)), isJson };
}

function failure(context: HubRouteContext, response: ServerResponse, error: unknown, wantsJson: boolean): void {
  const result = error instanceof SignInFailure ? error : new SignInFailure('unavailable', 'The sign-in service is not available. Try again later.');
  const status = statusOf(result);
  const retry: Record<string, string> = result.retryAfterSeconds ? { 'retry-after': String(result.retryAfterSeconds) } : {};
  if (wantsJson) {
    context.sendJson(response, status, { ok: false, kind: result.kind, error: result.message }, retry);
  } else {
    sendHtml(response, status, renderError(result.message), retry);
  }
}

/** One request to one sign-in method. */
interface Exchange {
  context: HubRouteContext;
  request: IncomingMessage;
  response: ServerResponse;
  id: string;
  url: URL;
}

async function start({ context, request, response, id, url }: Exchange): Promise<void> {
  const provider = context.hub.providers().find((candidate) => candidate.id === id);
  if (!provider) {
    return failure(context, response, new SignInFailure('unknown', 'Unknown sign-in method.'), false);
  }

  if (provider.kind === 'credentials') {
    const token = randomBytes(24).toString('base64url');
    sendHtml(response, 200, renderCredentialsForm(provider, token, undefined, sanitizeReturnTo(url.searchParams.get('returnTo'))), {
      'set-cookie': cookie(CSRF_COOKIE_NAME, token, request, { sameSite: 'Strict', maxAge: 600 })
    });

    return;
  }

  try {
    const returnTo = url.searchParams.get('returnTo') ?? undefined;
    const { redirectUrl, browserSecret } = await context.hub.begin(id, { loginHint: url.searchParams.get('login_hint') ?? undefined, returnTo });
    redirect(response, redirectUrl, [cookie(LOGIN_COOKIE_NAME, browserSecret, request, { sameSite: 'None', maxAge: 600 })]);
  } catch (error) {
    failure(context, response, error, false);
  }
}

async function login({ context, request, response, id }: Exchange): Promise<void> {
  const isForm = (request.headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded');
  const wantsJson = !isForm;
  if (!context.isSameOrigin(request)) {
    return failure(context, response, new SignInFailure('invalid', 'Sign-in failed. Check your details and try again.'), wantsJson);
  }

  try {
    const { fields } = await readFields(context, request);
    if (isForm) {
      const expected = readCookie(request.headers.cookie, CSRF_COOKIE_NAME);
      if (!expected || !safeEqual(expected, fields._csrf ?? '')) {
        throw new SignInFailure('invalid', 'That form has expired. Reload the page and try again.');
      }
    }

    delete fields._csrf;
    const returnTo = sanitizeReturnTo(fields.returnTo);
    delete fields.returnTo;
    const { sessionId } = await context.hub.verify(id, fields, clientKeyOf(request));
    const sessionCookie = formatSessionCookie(sessionId, isSecureRequest(request));
    if (wantsJson) {
      context.sendJson(response, 200, { ok: true, token: sessionId }, { 'set-cookie': sessionCookie });
    } else {
      redirect(response, returnTo, [sessionCookie, cookie(CSRF_COOKIE_NAME, '', request, { sameSite: 'Strict', maxAge: 0 })]);
    }
  } catch (error) {
    failure(
      context,
      response,
      error instanceof SyntaxError ? new SignInFailure('invalid', 'Sign-in failed. Check your details and try again.') : error,
      wantsJson
    );
  }
}

async function callback({ context, request, response, id, url }: Exchange): Promise<void> {
  try {
    const posted = request.method === 'POST' ? await readFields(context, request) : undefined;
    const form = posted?.fields ?? {};
    const headers = Object.fromEntries(Object.entries(request.headers).flatMap(([name, value]) => (typeof value === 'string' ? [[name, value]] : [])));
    const browserSecret = readCookie(request.headers.cookie, LOGIN_COOKIE_NAME);
    const { sessionId, returnTo } = await context.hub.complete(
      id,
      { method: request.method === 'POST' ? 'POST' : 'GET', query: Object.fromEntries(url.searchParams), form, headers },
      browserSecret
    );
    redirect(response, returnTo, [
      formatSessionCookie(sessionId, isSecureRequest(request)),
      cookie(LOGIN_COOKIE_NAME, '', request, { sameSite: 'None', maxAge: 0 })
    ]);
  } catch (error) {
    // The browser secret is single use: a failed callback clears it too.
    sendFailureWithClearedCookie(context, request, response, error);
  }
}

function sendFailureWithClearedCookie(context: HubRouteContext, request: IncomingMessage, response: ServerResponse, error: unknown): void {
  const result = error instanceof SignInFailure ? error : new SignInFailure('unavailable', 'The sign-in service is not available. Try again later.');
  sendHtml(response, statusOf(result), renderError(result.message), { 'set-cookie': cookie(LOGIN_COOKIE_NAME, '', request, { sameSite: 'None', maxAge: 0 }) });
}

async function metadata({ context, response, id }: Exchange): Promise<void> {
  const document = context.hub.metadata(id);
  if (!document) {
    return failure(context, response, new SignInFailure('unknown', 'Not found.'), false);
  }

  response.writeHead(200, { 'content-type': document.contentType, 'cache-control': 'no-store' });
  response.end(document.body);
}

const ACTIONS: Record<string, { methods: string[]; run: (exchange: Exchange) => Promise<void> }> = {
  start: { methods: ['GET'], run: start },
  login: { methods: ['POST'], run: login },
  callback: { methods: ['GET', 'POST'], run: callback },
  metadata: { methods: ['GET'], run: metadata }
};

/**
 * Serves the Hub's sign-in routes. Returns false for a request that is not one of them. A module registers no routes of its own:
 * everything here is the Hub's, including every byte of HTML.
 */
export async function handleHubAuthRoute(context: HubRouteContext, request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
  const { pathname } = url;
  const method = request.method ?? 'GET';
  if (method === 'GET' && pathname === '/api/auth/providers') {
    context.sendJson(response, 200, { authenticators: context.hub.providers() });

    return true;
  }

  if (method === 'GET' && pathname === '/auth/login') {
    const providers = context.hub.providers();
    if (providers.length === 1) {
      const returnTo = sanitizeReturnTo(url.searchParams.get('returnTo'));
      const suffix = returnTo === '/' ? '' : `?returnTo=${encodeURIComponent(returnTo)}`;
      redirect(response, `/auth/${encodeURIComponent(providers[0].id)}/start${suffix}`);
    } else {
      sendHtml(response, 200, renderProviderList(providers, undefined, sanitizeReturnTo(url.searchParams.get('returnTo'))));
    }

    return true;
  }

  const match = /^\/auth\/([a-z0-9][a-z0-9_-]{0,31})\/(start|login|callback|metadata)$/.exec(pathname);
  if (!match) {
    return false;
  }

  const [, id, action] = match;
  if (!context.hub.has(id)) {
    failure(context, response, new SignInFailure('unknown', 'Unknown sign-in method.'), false);

    return true;
  }

  const route = ACTIONS[action];
  if (route && route.methods.includes(method)) {
    await route.run({ context, request, response, id, url });
  } else {
    response.writeHead(405);
    response.end();
  }

  return true;
}
