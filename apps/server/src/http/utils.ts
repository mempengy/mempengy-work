import { existsSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, normalize, resolve, sep } from 'node:path';
import { StorageLimitError } from '@mempengy/core/blob-quota';
import type { BlobStore } from '@mempengy/core/storage';
import { decodeRpcValue, isBlobArgRef } from '@mempengy/shared/transport';
import { isSecureRequest } from '../auth';

export const MAX_AUTH_BYTES = 64 * 1024;
export const MAX_RPC_BYTES = 16 * 1024 * 1024;
export const MAX_BLOB_BYTES = 100 * 1024 * 1024;

export const MIME_BY_EXT: Record<string, string> = {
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

export class PayloadTooLargeError extends Error {
  constructor() {
    super('Request body too large');
  }
}

/** Thrown for a call that carries a key it may not: the request is refused whole, and nothing it carried is looked at again. */
export class LendRefused extends Error {}

export function sendJson(response: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    ...extraHeaders
  });
  response.end(payload);
}

/** The status and body for an error thrown while answering: a refused save says why, anything else is the server's fault. */
export function failureOf(error: unknown): { status: number; body: { ok: false; error: string; code?: string } } {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof StorageLimitError) {
    return { status: error.code === 'quota_exceeded' ? 507 : 413, body: { ok: false, error: message, code: error.code } };
  }

  if (error instanceof LendRefused) {
    return { status: 403, body: { ok: false, error: message } };
  }

  return { status: error instanceof PayloadTooLargeError ? 413 : 500, body: { ok: false, error: message } };
}

export function readBody(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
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
export function isAllowedWsOrigin(request: IncomingMessage): boolean {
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
export function isLoopbackRequest(request: IncomingMessage) {
  return (
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '') &&
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(request.headers.host ?? '')
  );
}

export function isSecurePairingRequest(request: IncomingMessage): boolean {
  if ((request.socket as { encrypted?: boolean }).encrypted) {
    return true;
  }

  const peer = request.socket.remoteAddress ?? '';

  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer) && isSecureRequest(request);
}

export function serveStatic(staticDir: string, pathname: string, response: ServerResponse): void {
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

export function isBinaryResult(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array || Buffer.isBuffer(value);
}

export async function resolveBlobArgs(args: unknown[], blobs: BlobStore): Promise<{ resolved: unknown[]; cleanupKeys: string[] }> {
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
