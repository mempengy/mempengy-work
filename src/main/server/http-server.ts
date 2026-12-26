import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, normalize, resolve } from 'node:path';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import type { EventChannel, IpcEvents } from '../../shared/ipc';
import type { EventFrame, HostDiscovery, RpcRequest, RpcResponse, WebBootstrap } from '../../shared/transport';
import type { BlobStore } from '../persistence/blob-store';
import type { EventHub } from '../platform/types';

export type RpcHandler = (senderId: string, ...args: unknown[]) => unknown | Promise<unknown>;

export interface HttpServerOptions {
  /** Auth token required on API, WebSocket, and blob routes (Stage 0 dev token). */
  token?: string;
  /** Registered RPC handlers keyed by IPC channel name (core + `contrib:*`). */
  handlers: Record<string, RpcHandler>;
  /** Shared EventHub fanned out to connected WebSocket clients. */
  events: EventHub;
  /** Binary storage backend backing `/api/blobs/*`. */
  blobs: BlobStore;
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

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) });
  res.end(payload);
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', rejectBody);
  });
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    return false;
  }

  return timingSafeEqual(bufA, bufB);
}

function isAuthorized(req: IncomingMessage, url: URL, expectedToken?: string): boolean {
  if (!expectedToken) {
    return true;
  }

  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    return safeEqual(header.slice('Bearer '.length).trim(), expectedToken);
  }

  const queryToken = url.searchParams.get('token');
  if (queryToken) {
    return safeEqual(queryToken, expectedToken);
  }

  return false;
}

function serveStatic(staticDir: string, pathname: string, res: ServerResponse): void {
  const root = resolve(staticDir);
  const clean = normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '');
  const candidate = resolve(root, clean === '/' ? 'index.html' : clean.replace(/^\/+/, ''));

  const target =
    candidate.startsWith(root) && existsSync(candidate) && statSync(candidate).isFile() ? candidate : resolve(root, 'index.html');

  if (!existsSync(target)) {
    res.writeHead(404);
    res.end('Not found');

    return;
  }

  const ext = extname(target).toLowerCase();
  const content = readFileSync(target);
  res.writeHead(200, {
    'content-type': MIME_BY_EXT[ext] ?? 'application/octet-stream',
    'content-length': content.byteLength
  });
  res.end(content);
}

/** Creates and starts the transport-agnostic HTTP + WebSocket server for Mempengy Work. */
export async function startHttpServer(options: HttpServerOptions, port = 0, host = '127.0.0.1'): Promise<RunningHttpServer> {
  const discovery: HostDiscovery = {
    name: options.host?.name ?? 'Mempengy Server',
    mode: options.host?.mode ?? 'server',
    auth: options.host?.auth ?? 'token',
    version: options.host?.version ?? '0.1.0',
    capabilities: options.host?.capabilities ?? ['livestreamBrowser']
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    const { pathname } = url;

    // Public discovery endpoint (never requires auth).
    if (req.method === 'GET' && pathname === '/.well-known/mempengy') {
      sendJson(res, 200, discovery);

      return;
    }

    // Bootstrap payload for the web renderer.
    if (req.method === 'GET' && pathname === '/api/bootstrap') {
      const payload: WebBootstrap = {
        surface: 'web',
        platform: 'server',
        capabilities: discovery.capabilities,
        appVersion: discovery.version
      };
      sendJson(res, 200, payload);

      return;
    }

    // Protected API routes.
    if (pathname.startsWith('/api/')) {
      if (!isAuthorized(req, url, options.token)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized' } satisfies RpcResponse);

        return;
      }

      // JSON-RPC dispatch: POST /api/rpc
      if (req.method === 'POST' && pathname === '/api/rpc') {
        try {
          const raw = await readBody(req);
          const body = JSON.parse(raw.toString('utf8')) as RpcRequest;
          const handler = options.handlers[body.channel];
          if (!handler) {
            sendJson(res, 404, { ok: false, error: `Unknown channel: ${body.channel}` } satisfies RpcResponse);

            return;
          }

          const senderId = String(req.headers['x-pengy-client-id'] ?? 'http');
          const result = await handler(senderId, ...(Array.isArray(body.args) ? body.args : []));
          sendJson(res, 200, { ok: true, result } satisfies RpcResponse);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          sendJson(res, 500, { ok: false, error: message } satisfies RpcResponse);
        }

        return;
      }

      // Blob upload: PUT /api/blobs
      if (req.method === 'PUT' && pathname === '/api/blobs') {
        try {
          const data = new Uint8Array(await readBody(req));
          const contentType = String(req.headers['content-type'] ?? 'application/octet-stream');
          const filename = typeof req.headers['x-pengy-filename'] === 'string' ? req.headers['x-pengy-filename'] : undefined;
          const blobKey = await options.blobs.put(data, { ownerId: 'local', contentType, filename });
          sendJson(res, 201, { ok: true, blobKey });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          sendJson(res, 500, { ok: false, error: message });
        }

        return;
      }

      // Blob download: GET /api/blobs/:key
      if (req.method === 'GET' && pathname.startsWith('/api/blobs/')) {
        const key = pathname.slice('/api/blobs/'.length);
        const data = await options.blobs.get(key);
        if (!data) {
          res.writeHead(404);
          res.end('Blob not found');

          return;
        }

        const meta = await options.blobs.meta(key);
        res.writeHead(200, {
          'content-type': meta?.contentType ?? 'application/octet-stream',
          'content-length': data.byteLength
        });
        res.end(data);

        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });

      return;
    }

    if (options.staticDir) {
      serveStatic(options.staticDir, pathname, res);

      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    if (url.pathname !== '/api/events' || !isAuthorized(req, url, options.token)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();

      return;
    }

    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      const clientId = url.searchParams.get('clientId') || randomUUID();
      const unregister = options.events.register({
        id: clientId,
        send: <Channel extends EventChannel>(channel: Channel, payload: IpcEvents[Channel]) => {
          if (ws.readyState !== ws.OPEN) {
            return false;
          }

          const frame: EventFrame<Channel> = { channel, payload };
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
      await new Promise<void>((resolveHttp, rejectHttp) => server.close((err) => (err ? rejectHttp(err) : resolveHttp())));
    }
  };
}
