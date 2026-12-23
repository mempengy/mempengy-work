/**
 * Keeps what `show_image` and `show_frame` put in the chat, and serves it. Each item is a snapshot in app data, so the chat still
 * shows it after the originals change. A page runs with no network: its CSP allows only its own files, and requests from a frame
 * are cancelled here as well. WebRTC gets past both; that gap is known (docs/show-tools-plan.md).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { FRAME_SCHEME, type Shown } from '../shared/shown';

export const MAX_SHOWN_BYTES = 25 * 1024 * 1024;

const ID = /^[0-9a-f-]{36}$/;

export const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
};

/** Tells the app how tall the page is. */
const SIZER = `<script>(()=>{const send=()=>{const b=document.body;if(b)parent.postMessage({pengyHeight:Math.ceil(b.getBoundingClientRect().height)+16},'*')};addEventListener('load',()=>{send();new ResizeObserver(send).observe(document.body)})})()</script>`;

export function frameCsp(id: string): string {
  const own = `${FRAME_SCHEME}://${id}`;

  return [
    'sandbox allow-scripts',
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: ${own}`,
    `style-src 'unsafe-inline' ${own}`,
    `img-src data: blob: ${own}`,
    `font-src data: ${own}`,
    `media-src data: blob: ${own}`,
    `connect-src data: blob: ${own}`,
    `worker-src blob: ${own}`,
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'"
  ].join('; ');
}

interface Meta {
  threadId: string;
  files: string[];
}

export class ShownStore {
  constructor(private dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  /** Copies the files in. `files` are [real path, name to serve it under]; the names have been checked to stay below the root. */
  add(threadId: string, shown: Omit<Shown, 'id'>, files: [string, string][]): Shown {
    const size = files.reduce((total, [from]) => total + statSync(from).size, 0);
    if (size > MAX_SHOWN_BYTES) {
      throw new Error(`These files are ${Math.ceil(size / 1024 / 1024)} MB together; the limit is ${MAX_SHOWN_BYTES / 1024 / 1024} MB.`);
    }

    const id = randomUUID();
    const root = join(this.dir, id);
    for (const [from, name] of files) {
      const to = join(root, 'files', name);
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(from, to);
    }

    writeFileSync(join(root, 'meta.json'), JSON.stringify({ threadId, files: files.map(([, name]) => name) } satisfies Meta));

    return { id, ...shown };
  }

  private meta(id: string): Meta | undefined {
    if (!ID.test(id) || !existsSync(join(this.dir, id, 'meta.json'))) {
      return undefined;
    }

    try {
      return JSON.parse(readFileSync(join(this.dir, id, 'meta.json'), 'utf8'));
    } catch {
      return undefined;
    }
  }

  /** Answers a `pengy-frame://` request. Only the names that were copied in are served, so no path can reach anything else. */
  respond(url: string): Response {
    let id = '';
    let name = '';
    try {
      const parsed = new URL(url);
      id = parsed.hostname;
      name = decodeURIComponent(parsed.pathname.slice(1));
    } catch {
      return new Response('Bad request', { status: 400 });
    }

    if (!this.meta(id)?.files.includes(name)) {
      return new Response('Not found', { status: 404 });
    }

    const ext = extname(name).toLowerCase();
    let body: Buffer = readFileSync(join(this.dir, id, 'files', name));
    // Without a doctype the body stretches to the frame, so its height would say nothing about the content.
    if (ext === '.html' || ext === '.htm') {
      body = Buffer.concat([
        Buffer.from(/^\uFEFF?\s*<!doctype/i.test(body.subarray(0, 512).toString('utf8')) ? '' : '<!doctype html>'),
        body,
        Buffer.from(SIZER)
      ]);
    }

    return new Response(new Uint8Array(body), {
      headers: {
        'content-type': CONTENT_TYPES[ext] ?? 'application/octet-stream',
        'content-security-policy': frameCsp(id),
        // A sandboxed frame has no origin of its own, so loading its own files is a cross-origin request.
        'access-control-allow-origin': '*',
        'x-content-type-options': 'nosniff',
        'x-dns-prefetch-control': 'off'
      }
    });
  }

  /** Removes what belonged to deleted chats, unless a fork or side chat still shows it. */
  prune(chatExists: (threadId: string) => boolean, stillShown: (id: string) => boolean) {
    for (const id of readdirSync(this.dir)) {
      const meta = this.meta(id);
      if (meta && !chatExists(meta.threadId) && !stillShown(id)) {
        rmSync(join(this.dir, id), { recursive: true, force: true });
      }
    }
  }
}
