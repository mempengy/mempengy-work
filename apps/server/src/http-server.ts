import { requestClient } from '@mempengy/core/platform/node-platform';
import { assertWithinLimits, StorageLimitError, type StorageLimits } from '@mempengy/core/blob-quota';
import { debugKeySharing, shortId } from '@mempengy/core/debug-key-sharing';
import { runAsUser } from './identity';
import type { DesktopKeys } from './byok';
import type { HostCapability } from '@mempengy/shared/places';
import { parseModelLend, type ModelLend } from '@mempengy/shared/model-lend';
import { routingOf } from '@mempengy/shared/place-rpc';
import { carryingLend } from './turn-keys';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, normalize, resolve, sep } from 'node:path';
import { pipeline, Readable, type Duplex } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import { LoginThrottle } from './hub/throttle';
import { keepAlive, linkOfSocket, type ComputeEndpoint } from '@mempengy/core/workspace/remote';
import type { EventChannel, IpcEvents } from '@mempengy/shared/ipc';
import {
  decodeRpcValue,
  encodeRpcValue,
  isBlobArgRef,
  type HostDiscovery,
  type RpcRequest,
  LATE_ANSWER_HEADER,
  type RpcResponse,
  type WebBootstrap
} from '@mempengy/shared/transport';
import type { BlobStore } from '@mempengy/core/storage';
import type { EventHub } from '@mempengy/core/platform/types';
import { theme } from '@mempengy/themes/active';
import { formatSessionCookie, isSecureRequest, readCookie, ServerAuth, SESSION_COOKIE_NAME } from './auth';
import { replyInTime, type RpcAnswer } from './late-answers';
import { PairingCodes } from './pairing';
import type { ServerState, SessionRecord } from './state';
import type { HubAuth } from './hub/hub-auth';
import { SessionGate } from './hub/session-gate';
import { handleHubAuthRoute } from './hub/routes';

export type RpcHandler = (senderId: string, ...args: unknown[]) => unknown | Promise<unknown>;

export interface Download {
  name: string;
  size: number;
  body: Readable;
}

export interface HttpServerOptions {
  /** Auth token required on API, WebSocket, and blob routes (Stage 0 dev token). */
  token?: string;
  /** Registered RPC handlers keyed by IPC channel name (core + `contrib:*`). */
  handlers: Record<string, RpcHandler>;
  /** Shared EventHub fanned out to connected WebSocket clients. */
  events: EventHub;
  /** Binary storage backend backing `/api/blobs/*`. */
  blobs: BlobStore;
  /** What each user may store. An upload over the largest size is refused before its body is read. */
  storageLimits?: StorageLimits;
  /** Optional headless frame handler backing `GET /frames/*`. */
  handleFrameRequest?: (pathname: string, search?: string) => Promise<Response>;
  /** Optional workspace file resolver backing `GET /api/files/download`. */
  locateWorkspaceFile?: (path: string, threadId?: string) => Promise<string | null>;
  /** Where the files of a chat are elsewhere than on this machine: reads one for a download. Used instead of `locateWorkspaceFile`. */
  openDownload?: (path: string, threadId?: string) => Promise<Download | null>;
  /** Users' containers, on a server that runs the agent in them: they sign in with their own credential and have their own routes. */
  containers?: {
    handle(request: IncomingMessage, response: ServerResponse): boolean;
    upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean;
  };
  /** Optional HTTPS OAuth connector callback handler backing `GET /oauth/connectors/callback`. */
  handleOAuthCallback?: (url: URL) => { status: number; html: string } | Promise<{ status: number; html: string }>;
  desktopKeys?: DesktopKeys;
  /** Where compute runtimes dial in with their own credential, on `/api/compute`. Without it the path does not exist. */
  compute?: ComputeEndpoint;
  /** Whether this process can take work now (its database answers). Without it `/readyz` is as `/healthz`. */
  isReady?: () => Promise<boolean>;
  /** Which roles this process runs, told on `/healthz` and `/readyz`. */
  roles?: readonly string[];
  /** Where sessions and pairing codes live. Defaults to in-memory stores, which suit a single replica. */
  state?: Pick<ServerState, 'sessions' | 'pairing'>;
  /** Makes the Hub's sign-in layer from the server's session handling. Without it the server is single-user and uses `token`. */
  createHub?: (auth: ServerAuth) => HubAuth | Promise<HubAuth>;
  /** Allow a paired Desktop session to share keys over HTTP when BYOK is enabled. */
  allowByokHttp?: boolean;
  /** Clear in-memory user-scoped credentials and authorization decisions after sign-out. */
  onLogout?: () => void;
  /** Optional directory containing the built Vite renderer (`out/renderer`). */
  staticDir?: string;
  /** Advertised host metadata for `GET /.well-known/mempengy` and `/api/bootstrap`. */
  host?: Partial<HostDiscovery>;
}

export interface RunningHttpServer {
  server: Server;
  wss: WebSocketServer;
  url: string;
  port: number;
  close(): Promise<void>;
}

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon'
};

function sendJson(response: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    ...extraHeaders
  });
  response.end(payload);
}

const MAX_AUTH_BYTES = 64 * 1024;
const MAX_RPC_BYTES = 16 * 1024 * 1024;
const MAX_BLOB_BYTES = 100 * 1024 * 1024;

class PayloadTooLargeError extends Error {
  constructor() {
    super('Request body too large');
  }
}

/** The status and body for an error thrown while answering: a refused save says why, anything else is the server's fault. */
/** Thrown for a call that carries a key it may not: the request is refused whole, and nothing it carried is looked at again. */
class LendRefused extends Error {}

function failureOf(error: unknown): { status: number; body: { ok: false; error: string; code?: string } } {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof StorageLimitError) {
    return { status: error.code === 'quota_exceeded' ? 507 : 413, body: { ok: false, error: message, code: error.code } };
  }

  if (error instanceof LendRefused) {
    return { status: 403, body: { ok: false, error: message } };
  }

  return { status: error instanceof PayloadTooLargeError ? 413 : 500, body: { ok: false, error: message } };
}

function readBody(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let failed = false;
    request.on('data', (chunk: Buffer) => {
      if (failed) {
        return;
      }

      total += chunk.byteLength;
      if (total > maxBytes) {
        failed = true;
        request.destroy();
        rejectBody(new PayloadTooLargeError());

        return;
      }

      chunks.push(chunk);
    });
    request.on('end', () => {
      if (!failed) {
        resolveBody(Buffer.concat(chunks));
      }
    });
    request.on('error', (error) => {
      if (!failed) {
        rejectBody(error);
      }
    });
  });
}

/** Prevents Cross-Site WebSocket Hijacking (CSWSH) when a browser sends an Origin header. */
function isAllowedWsOrigin(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  if (!origin) {
    return true;
  }

  const host = request.headers.host;
  if (!host) {
    return false;
  }

  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Trust forwarded HTTPS only from a reverse proxy on the same machine. */
function isLoopbackRequest(request: IncomingMessage) {
  return (
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '') &&
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(request.headers.host ?? '')
  );
}

function isSecurePairingRequest(request: IncomingMessage): boolean {
  if ((request.socket as { encrypted?: boolean }).encrypted) {
    return true;
  }

  const peer = request.socket.remoteAddress ?? '';

  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer) && isSecureRequest(request);
}

function serveStatic(staticDir: string, pathname: string, response: ServerResponse): void {
  const root = resolve(staticDir);
  const clean = normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '');
  const candidate = resolve(root, clean === '/' ? 'index.html' : clean.replace(/^\/+/, ''));
  const isInsideRoot = candidate === root || candidate.startsWith(`${root}${sep}`);
  const isFileHit = isInsideRoot && existsSync(candidate) && statSync(candidate).isFile();

  // Never serve index.html for missing JS/CSS/font/image assets.
  if (!isFileHit && extname(clean) && extname(clean).toLowerCase() !== '.html') {
    response.writeHead(404);
    response.end('Not found');

    return;
  }

  const target = isFileHit ? candidate : resolve(root, 'index.html');
  if (!existsSync(target)) {
    response.writeHead(404);
    response.end('Not found');

    return;
  }

  const ext = extname(target).toLowerCase();
  let content: Buffer = readFileSync(target);
  // Inject <base href="/"> so relative `./assets/...` paths resolve cleanly when refreshing nested SPA routes like `/p/:id/t/:id`.
  if (ext === '.html') {
    const html = content.toString('utf8');
    if (!/<base\b/i.test(html)) {
      content = Buffer.from(html.replace(/<head([^>]*)>/i, '<head$1><base href="/" />'), 'utf8');
    }
  }

  response.writeHead(200, {
    'content-type': MIME_BY_EXT[ext] ?? 'application/octet-stream',
    'content-length': content.byteLength
  });
  response.end(content);
}

function isBinaryResult(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array || Buffer.isBuffer(value);
}

async function resolveBlobArgs(args: unknown[], blobs: BlobStore): Promise<{ resolved: unknown[]; cleanupKeys: string[] }> {
  const cleanupKeys: string[] = [];
  const resolved = await Promise.all(
    args.map(async (arg) => {
      if (!isBlobArgRef(arg)) {
        return decodeRpcValue(arg);
      }

      const bytes = await blobs.get(arg.__pengyBlobKey);
      if (!bytes) {
        throw new Error(`Uploaded blob not found: ${arg.__pengyBlobKey}`);
      }

      cleanupKeys.push(arg.__pengyBlobKey);

      return bytes;
    })
  );

  return { resolved, cleanupKeys };
}

function discoveryCapabilities(options: HttpServerOptions, allowByokHttp: boolean): HostCapability[] {
  const capabilities = new Set<HostCapability>(options.host?.capabilities ?? ['livestreamBrowser']);
  capabilities.delete('byokHttp');
  if (options.desktopKeys) {
    capabilities.add('byok');
  }

  if (allowByokHttp) {
    capabilities.add('byokHttp');
  }

  return [...capabilities];
}

/** What this server says of itself to who asks before signing in. */
function describeHost(options: HttpServerOptions, gate: Pick<SessionGate, 'describe'>, allowByokHttp: boolean): HostDiscovery {
  return {
    name: options.host?.name ?? `${theme.brand.shortName} Server`,
    ...gate.describe({ mode: options.host?.mode ?? 'server', auth: options.host?.auth ?? 'token' }),
    version: options.host?.version ?? '0.1.0',
    capabilities: discoveryCapabilities(options, allowByokHttp)
  };
}

/**
 * The key a call carries for its turn. Only a call that can use a model takes one, and only over a connection that keeps it private
 * (the same rule as lending a key to list models). A call that takes none says so, so the chat knows nobody is lending now.
 */
function lendOfCall(body: RpcRequest, { isPrivate, canLend }: { isPrivate: boolean; canLend: boolean }): { applies: boolean; lend?: ModelLend } {
  const usesModel = routingOf(body.channel)?.usesModel === true;
  if (body.lend === undefined) {
    return { applies: canLend && usesModel };
  }

  if (!usesModel || !canLend || !isPrivate) {
    throw new LendRefused('Key sharing requires an allowed connection, and a call that uses a model.');
  }

  try {
    return { applies: true, lend: parseModelLend(body.lend) };
  } catch {
    throw new LendRefused('Invalid key.');
  }
}

function createAuthServices(options: HttpServerOptions): { auth: ServerAuth; pairing: PairingCodes } {
  const auth = new ServerAuth(
    options.token,
    () => {
      options.onLogout?.();
    },
    options.state?.sessions,
    Boolean(options.createHub)
  );

  return { auth, pairing: new PairingCodes(Date.now, options.state?.pairing) };
}

/** Finds the session behind a WebSocket upgrade: the cookie's if it is live, otherwise the bearer token's. */
async function resolveSocketSession(
  auth: ServerAuth,
  request: IncomingMessage
): Promise<{ sessionId: string | undefined; session: SessionRecord | undefined }> {
  const header = request.headers.authorization;
  const bearer = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : undefined;
  const cookie = readCookie(request.headers.cookie, SESSION_COOKIE_NAME);
  const cookieSession = await auth.getSession(cookie);
  if (cookieSession) {
    return { sessionId: cookie, session: cookieSession };
  }

  return { sessionId: bearer, session: await auth.getSession(bearer) };
}

/** Downloads of files that are on this machine. */
function localDownloads(locate: HttpServerOptions['locateWorkspaceFile']): HttpServerOptions['openDownload'] {
  return (
    locate &&
    (async (path, threadId) => {
      const found = await locate(path, threadId);
      if (!found || !existsSync(found) || !statSync(found).isFile()) {
        return null;
      }

      return { name: basename(found), size: statSync(found).size, body: createReadStream(found) };
    })
  );
}

/** Creates and starts the transport-agnostic HTTP + WebSocket server for Mempengy Work. */
export async function startHttpServer(options: HttpServerOptions, port = 0, host = '127.0.0.1'): Promise<RunningHttpServer> {
  const { auth, pairing } = createAuthServices(options);
  const hub = options.createHub ? await options.createHub(auth) : undefined;
  const gate = new SessionGate(auth, hub);
  const wss = new WebSocketServer({ noServer: true });
  const sessionSockets = new Map<string, Set<WebSocket>>();
  const disconnectSession = (sessionId: string | undefined) => {
    if (!sessionId) {
      return;
    }

    for (const socket of sessionSockets.get(sessionId) ?? []) {
      socket.close(1008, 'Session ended');
    }

    sessionSockets.delete(sessionId);
  };

  const allowByokHttp = !!options.desktopKeys && options.allowByokHttp === true;
  const discovery = describeHost(options, gate, allowByokHttp);
  const hostInfo = { name: discovery.name, mode: discovery.mode, auth: discovery.auth };
  const openDownload = options.openDownload ?? localDownloads(options.locateWorkspaceFile);

  /** The session a request names: its bearer token's when that is one, otherwise its cookie's. */
  const requesterOf = async (request: IncomingMessage): Promise<string | undefined> => {
    const bearer = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1];

    return (await auth.hasSession(bearer)) ? bearer : readCookie(request.headers.cookie, SESSION_COOKIE_NAME);
  };

  const joinFailures = new LoginThrottle({ maxFailures: 10, windowMs: 60_000 });
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? '127.0.0.1'}`);
    const { pathname } = url;

    if (options.containers?.handle(request, response)) {
      return;
    }

    // Liveness and readiness, for Compose and Kubernetes: no sign-in, and nothing about users.
    if (request.method === 'GET' && (pathname === '/healthz' || pathname === '/readyz')) {
      const isReady = pathname === '/healthz' || !options.isReady || (await options.isReady());
      sendJson(response, isReady ? 200 : 503, { ok: isReady, roles: options.roles ?? ['control', 'loop'] }, { 'cache-control': 'no-store' });

      return;
    }

    // Public discovery endpoint (never requires auth).
    if (request.method === 'GET' && pathname === '/.well-known/mempengy') {
      sendJson(response, 200, discovery);

      return;
    }

    // The Hub's own sign-in routes: provider list, login form, callbacks. A module registers none.
    if (hub && (await handleHubAuthRoute({ hub, sendJson, readBody, isSameOrigin: isAllowedWsOrigin }, request, response, url))) {
      return;
    }

    // A computer's first contact: a single-use join token for its own credential. Not a user session; the token is the proof.
    if (request.method === 'POST' && pathname === '/api/compute/join' && options.compute) {
      if (joinFailures.retryAfterSeconds(request.socket.remoteAddress ?? '') > 0) {
        sendJson(response, 429, { ok: false, error: 'Too many wrong join codes. Wait a minute.' });

        return;
      }

      try {
        const raw = await readBody(request, MAX_AUTH_BYTES);
        const body = JSON.parse(raw.toString('utf8')) as { token?: unknown };
        const joined = typeof body.token === 'string' ? await options.compute.redeemJoinToken(body.token) : null;
        if (!joined) {
          joinFailures.recordFailure(request.socket.remoteAddress ?? '');
          sendJson(response, 401, { ok: false, error: 'The join code is wrong, used, or out of time.' });

          return;
        }

        sendJson(response, 200, joined, { 'cache-control': 'no-store' });
      } catch {
        sendJson(response, 400, { ok: false, error: 'Invalid join request.' });
      }

      return;
    }

    // Bootstrap payload for the web renderer (always readable; reports auth status).
    if (request.method === 'GET' && pathname === '/api/bootstrap') {
      const payload: WebBootstrap = {
        surface: 'web',
        platform: 'server',
        authenticated: await auth.isAuthorized(request, url),
        host: hostInfo,
        capabilities: discovery.capabilities,
        appVersion: discovery.version
      };
      sendJson(response, 200, payload);

      return;
    }

    // Session login: POST /api/auth/login -> sets HttpOnly session cookie.
    if (request.method === 'POST' && pathname === '/api/auth/login') {
      try {
        const raw = await readBody(request, MAX_AUTH_BYTES);
        const body = JSON.parse(raw.toString('utf8')) as { token?: string };
        if (!auth.verifyToken(body.token)) {
          sendJson(response, 401, { ok: false, error: 'Invalid access token.' });

          return;
        }

        const sessionId = await auth.createSession();
        const cookie = formatSessionCookie(sessionId, isSecureRequest(request));
        sendJson(response, 200, { ok: true, host: hostInfo }, { 'set-cookie': cookie });
      } catch {
        sendJson(response, 400, { ok: false, error: 'Invalid request body.' });
      }

      return;
    }

    // Session logout: POST /api/auth/logout -> invalidates and clears session cookie.
    if (request.method === 'POST' && pathname === '/api/auth/logout') {
      if (!(await auth.isAuthorized(request, url)) || !isAllowedWsOrigin(request)) {
        sendJson(response, 401, { ok: false, error: 'Unauthorized' });

        return;
      }

      const session = readCookie(request.headers.cookie, SESSION_COOKIE_NAME);
      disconnectSession(session);
      let redirectUrl = await gate.end(session);
      const authorization = request.headers.authorization;
      if (authorization?.startsWith('Bearer ')) {
        const token = authorization.slice('Bearer '.length).trim();
        disconnectSession(token);
        redirectUrl ??= await gate.end(token);
      }

      const expired = formatSessionCookie('', isSecureRequest(request), 0);
      sendJson(response, 200, { ok: true, ...(redirectUrl ? { redirectUrl } : {}) }, { 'set-cookie': expired });

      return;
    }

    if (request.method === 'POST' && pathname === '/api/pairing/exchange') {
      if (!isSecurePairingRequest(request) && !isLoopbackRequest(request)) {
        sendJson(response, 403, { ok: false, error: 'Pairing requires HTTPS.' });

        return;
      }

      try {
        const raw = await readBody(request, MAX_AUTH_BYTES);
        const body = JSON.parse(raw.toString('utf8')) as { code?: unknown; verifier?: string };
        const redeemed =
          typeof body.code === 'string'
            ? await pairing.redeem(body.code, typeof body.verifier === 'string' ? body.verifier : undefined, !isSecurePairingRequest(request))
            : undefined;
        // A paired device gets the user of the session that made the code, not a fresh anonymous session.
        const pairedToken = await gate.pairedSession(redeemed);
        if (!pairedToken) {
          sendJson(response, 401, { ok: false, error: 'Pairing code is invalid or expired.' });

          return;
        }

        sendJson(response, 200, { ok: true, token: pairedToken }, { 'cache-control': 'no-store' });
      } catch {
        sendJson(response, 400, { ok: false, error: 'Invalid pairing request.' });
      }

      return;
    }

    // Session status check: GET /api/auth/session
    if (request.method === 'GET' && pathname === '/api/auth/session') {
      sendJson(response, 200, { authenticated: await auth.isAuthorized(request, url), host: hostInfo });

      return;
    }

    // Public HTTPS OAuth connector callback: GET /oauth/connectors/callback
    if (request.method === 'GET' && pathname === '/oauth/connectors/callback' && options.handleOAuthCallback) {
      const outcome = await options.handleOAuthCallback(url);
      const body = Buffer.from(outcome.html, 'utf8');
      response.writeHead(outcome.status, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': body.byteLength
      });
      response.end(body);

      return;
    }

    // Sandboxed HTML/A2UI frame route: GET /frames/* (protected by the same session/token auth as /api/*)
    if (request.method === 'GET' && pathname.startsWith('/frames/') && options.handleFrameRequest) {
      if (!(await auth.isAuthorized(request, url))) {
        response.writeHead(401);
        response.end('Unauthorized');

        return;
      }

      // A frame shows something of a chat, so it is read as the person the session is for.
      const frameSession = await gate.current(await requesterOf(request));
      if (gate.refuses(frameSession)) {
        response.writeHead(401);
        response.end('Unauthorized');

        return;
      }

      const handleFrame = options.handleFrameRequest;
      try {
        const frameResponse = await runAsUser(gate.userOf(frameSession), () => handleFrame(pathname, url.search));
        const headers: Record<string, string> = {};
        frameResponse.headers.forEach((value, key) => {
          headers[key] = value;
        });
        const body = Buffer.from(await frameResponse.arrayBuffer());
        response.writeHead(frameResponse.status, { ...headers, 'content-length': body.byteLength });
        response.end(body);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        response.writeHead(500);
        response.end(message);
      }

      return;
    }

    // Protected API routes.
    if (pathname.startsWith('/api/')) {
      if (!(await auth.isAuthorized(request, url))) {
        sendJson(response, 401, { ok: false, error: 'Unauthorized' } satisfies RpcResponse);

        return;
      }

      const requesterSession = await requesterOf(request);
      // In Hub mode this also refreshes the session with its module when it is due, and ends it if the module says so.
      const session = await gate.current(requesterSession);
      if (gate.refuses(session)) {
        sendJson(response, 401, { ok: false, error: 'Unauthorized' } satisfies RpcResponse);

        return;
      }

      const user = gate.userOf(session);

      if (request.method === 'POST' && pathname === '/api/pairing/code') {
        const challenge = url.searchParams.get('challenge') ?? undefined;
        if (challenge && !/^[a-zA-Z0-9_-]{43}$/.test(challenge)) {
          sendJson(response, 400, { error: 'Invalid connection challenge.' });

          return;
        }

        if (!auth.requiresAuth || (!isSecurePairingRequest(request) && !(challenge && isLoopbackRequest(request))) || !isAllowedWsOrigin(request)) {
          sendJson(response, 403, { ok: false, error: 'Pairing requires HTTPS and a same-origin request.' });

          return;
        }

        try {
          sendJson(response, 200, { ok: true, code: await pairing.create(challenge, requesterSession), expiresIn: 60 }, { 'cache-control': 'no-store' });
        } catch {
          sendJson(response, 429, { ok: false, error: 'Too many pending pairing requests.' });
        }

        return;
      }

      // Binary-return RPC dispatch: POST /api/rpc/binary (streams Uint8Array directly without JSON bloat)
      if (request.method === 'POST' && pathname === '/api/rpc/binary') {
        const cleanupKeys: string[] = [];
        try {
          const raw = await readBody(request, MAX_RPC_BYTES);
          const body = JSON.parse(raw.toString('utf8')) as RpcRequest;
          const handler = options.handlers[body.channel];
          if (!handler) {
            sendJson(response, 404, { ok: false, error: `Unknown channel: ${body.channel}` } satisfies RpcResponse);

            return;
          }

          const senderId = String(request.headers['x-pengy-client-id'] ?? 'http');
          const { resolved, cleanupKeys: keys } = await runAsUser(user, () => resolveBlobArgs(Array.isArray(body.args) ? body.args : [], options.blobs));
          cleanupKeys.push(...keys);
          const { applies, lend } = lendOfCall(body, { canLend: !!options.desktopKeys, isPrivate: allowByokHttp || isSecurePairingRequest(request) });
          const call = () => requestClient.run(senderId, () => handler(senderId, ...resolved));
          const result = await runAsUser(user, () => (applies ? carryingLend(lend, call) : call()));
          if (result === null || result === undefined) {
            response.writeHead(204);
            response.end();

            return;
          }

          if (!isBinaryResult(result)) {
            sendJson(response, 500, { ok: false, error: `Channel ${body.channel} did not return binary data` } satisfies RpcResponse);

            return;
          }

          response.writeHead(200, {
            'content-type': 'application/octet-stream',
            'content-length': result.byteLength
          });
          response.end(result);
        } catch (error) {
          const { status, body: failure } = failureOf(error);
          if (status >= 500) {
            console.error('[rpc] POST /api/rpc failed:', error);
          }

          sendJson(response, status, failure satisfies RpcResponse);
        } finally {
          await runAsUser(user, () => Promise.all(cleanupKeys.map((key) => options.blobs.delete(key).catch(() => undefined))));
        }

        return;
      }

      // JSON-RPC dispatch: POST /api/rpc
      if (request.method === 'POST' && pathname === '/api/rpc') {
        const senderId = String(request.headers['x-pengy-client-id'] ?? 'http');
        const answer = async (): Promise<RpcAnswer> => {
          const cleanupKeys: string[] = [];
          try {
            const raw = await readBody(request, MAX_RPC_BYTES);
            const body = JSON.parse(raw.toString('utf8')) as RpcRequest;
            const handler = options.handlers[body.channel];
            if (!handler) {
              return { status: 404, body: { ok: false, error: `Unknown channel: ${body.channel}` } };
            }

            const { resolved, cleanupKeys: keys } = await runAsUser(user, () => resolveBlobArgs(Array.isArray(body.args) ? body.args : [], options.blobs));
            cleanupKeys.push(...keys);
            const { applies, lend } = lendOfCall(body, { canLend: !!options.desktopKeys, isPrivate: allowByokHttp || isSecurePairingRequest(request) });
            const call = () => requestClient.run(senderId, () => handler(senderId, ...resolved));
            const result = await runAsUser(user, () => (applies ? carryingLend(lend, call) : call()));

            return { status: 200, body: { ok: true, result: encodeRpcValue(result) } };
          } catch (error) {
            const failure = failureOf(error);
            if (failure.status >= 500) {
              console.error('[rpc] POST /api/rpc failed:', error);
            }

            return failure;
          } finally {
            await runAsUser(user, () => Promise.all(cleanupKeys.map((key) => options.blobs.delete(key).catch(() => undefined))));
          }
        };

        if (!request.headers[LATE_ANSWER_HEADER]) {
          const { status, body } = await answer();
          sendJson(response, status, body);

          return;
        }

        const runAsCaller = (send: () => void) => runAsUser(user, send);
        const { status, body, afterReply } = await replyInTime(answer(), { clientId: senderId, events: options.events, runAsCaller });
        sendJson(response, status, body);
        afterReply?.();

        return;
      }

      // Blob upload: PUT /api/blobs
      if (request.method === 'PUT' && pathname === '/api/blobs') {
        try {
          const maxUpload = options.storageLimits?.maxUploadBytes;
          const declared = Number(request.headers['content-length']);
          if (maxUpload !== undefined && declared > 0) {
            // Said before the body is read, so that a file that is too large costs the server nothing.
            assertWithinLimits(declared, 0, { maxUploadBytes: maxUpload });
          }

          let body: Buffer;
          try {
            body = await readBody(request, Math.min(MAX_BLOB_BYTES, maxUpload ?? MAX_BLOB_BYTES));
          } catch (error) {
            if (error instanceof PayloadTooLargeError && maxUpload !== undefined) {
              assertWithinLimits(maxUpload + 1, 0, { maxUploadBytes: maxUpload });
            }

            throw error;
          }

          const data = new Uint8Array(body);
          const contentType = String(request.headers['content-type'] ?? 'application/octet-stream');
          const filename = typeof request.headers['x-pengy-filename'] === 'string' ? request.headers['x-pengy-filename'] : undefined;
          const blobKey = await runAsUser(user, () => options.blobs.put(data, { ownerId: user.id, contentType, filename }));
          sendJson(response, 201, { ok: true, blobKey });
        } catch (error) {
          const { status, body: failure } = failureOf(error);
          sendJson(response, status, failure);
        }

        return;
      }

      // Blob download (streamed): GET /api/blobs/:key
      if (request.method === 'GET' && pathname.startsWith('/api/blobs/')) {
        const key = pathname.slice('/api/blobs/'.length);
        const stream = await runAsUser(user, () => options.blobs.stream(key));
        if (!stream) {
          response.writeHead(404);
          response.end('Blob not found');

          return;
        }

        const meta = await runAsUser(user, () => options.blobs.meta(key));
        response.writeHead(200, {
          'content-type': meta?.contentType ?? 'application/octet-stream',
          ...(meta ? { 'content-length': meta.size } : {})
        });
        Readable.fromWeb(stream as never).pipe(response);

        return;
      }

      // Workspace file streaming download: GET /api/files/download?path=...&threadId=...
      if (request.method === 'GET' && pathname === '/api/files/download' && openDownload) {
        try {
          const filePath = url.searchParams.get('path');
          const threadId = url.searchParams.get('threadId') ?? undefined;
          if (!filePath) {
            sendJson(response, 400, { ok: false, error: 'Missing path parameter.' });

            return;
          }

          const download = await runAsUser(user, () => openDownload(filePath, threadId));
          if (!download) {
            response.writeHead(404);
            response.end('File not found');

            return;
          }

          const filename = download.name.replace(/["\r\n]/g, '_');
          response.writeHead(200, {
            'content-type': MIME_BY_EXT[extname(download.name).toLowerCase()] ?? 'application/octet-stream',
            'content-disposition': `attachment; filename="${filename}"`,
            'content-length': download.size
          });
          // A read that fails half-way ends the connection, so the browser does not take what it has for the file.
          pipeline(download.body, response, () => undefined);
        } catch (error) {
          const status = error instanceof PayloadTooLargeError ? 413 : 500;
          const message = error instanceof Error ? error.message : String(error);
          sendJson(response, status, { ok: false, error: message });
        }

        return;
      }

      sendJson(response, 404, { ok: false, error: 'Not found' });

      return;
    }

    if (options.staticDir) {
      serveStatic(options.staticDir, pathname, response);

      return;
    }

    response.writeHead(404);
    response.end('Not found');
  });

  server.on('upgrade', async (request, socket, head) => {
    if (options.containers?.upgrade(request, socket, head)) {
      return;
    }

    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? '127.0.0.1'}`);
    if (url.pathname === '/api/compute' && options.compute) {
      // A runtime is not a browser or a signed-in user: it has its own credential, which opens this channel and nothing else.
      const header = request.headers.authorization;
      const runtime = await options.compute.authenticate(header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : undefined);
      if (!runtime) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();

        return;
      }

      wss.handleUpgrade(request, socket, head, (ws: WebSocket) => {
        keepAlive(ws);
        options.compute!.accept(runtime, linkOfSocket(ws));
      });

      return;
    }

    if (url.pathname !== '/api/events') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();

      return;
    }

    if (!isAllowedWsOrigin(request)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();

      return;
    }

    if (!(await auth.isAuthorized(request, url))) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();

      return;
    }

    // Read once here so the socket's send callback, which must answer at once, only compares clocks.
    const { sessionId, session } = await resolveSocketSession(auth, request);
    wss.handleUpgrade(request, socket, head, (ws: WebSocket) => {
      if (sessionId && session) {
        const generation = session.generation;
        const sockets = sessionSockets.get(sessionId) ?? new Set<WebSocket>();
        sockets.add(ws);
        sessionSockets.set(sessionId, sockets);
        debugKeySharing('socket opened', { session: shortId(generation ?? sessionId), sockets: sockets.size });
        ws.once('close', () => {
          sockets.delete(ws);
          if (!sockets.size) {
            sessionSockets.delete(sessionId);
          }
        });
      }

      const clientId = url.searchParams.get('clientId') || randomUUID();
      const unregister = options.events.register({
        id: clientId,
        ownerId: hub && session ? gate.userOf(session).id : undefined,
        send: <Channel extends EventChannel>(channel: Channel, payload: IpcEvents[Channel]) => {
          if (sessionId && session && sessionSockets.has(sessionId) && session.expiresAt <= Date.now()) {
            disconnectSession(sessionId);

            return false;
          }

          if (ws.readyState !== ws.OPEN) {
            return false;
          }

          const frame = { channel, payload: encodeRpcValue(payload) };
          ws.send(JSON.stringify(frame));

          return true;
        }
      });

      ws.on('close', unregister);
      ws.on('error', unregister);
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, host, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;

  return {
    server,
    wss,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    close: async () => {
      for (const client of wss.clients) {
        client.close();
      }

      await new Promise<void>((resolveWss) => wss.close(() => resolveWss()));
      await new Promise<void>((resolveHttp, rejectHttp) => server.close((error) => (error ? rejectHttp(error) : resolveHttp())));
    }
  };
}
