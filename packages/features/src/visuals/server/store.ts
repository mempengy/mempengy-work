/**
 * Keeps what `show_image` and `show_frame` put in the chat, and serves it on the app's sandboxed page scheme.
 * The files are read from this machine here; the feature's data half keeps them.
 */
import { readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { CONTENT_TYPES, frameCsp } from '@mempengy/feature-api/main';
import { MAX_SHOWN_BYTES, type Shown } from '@mempengy/shared/features/visuals/common/shown';
import type { ShownData } from '../data/operations';

/** Tells the app how tall the page is. */
const SIZER = `<script>(()=>{const send=()=>{const b=document.body;if(b)parent.postMessage({pengyHeight:Math.ceil(b.getBoundingClientRect().height)+16},'*')};addEventListener('load',()=>{send();new ResizeObserver(send).observe(document.body)})})()</script>`;

export class ShownStore {
  constructor(private readonly kept: ShownData) {}

  /** Copies the files into what is kept. `files` are [real path, name to serve it under]. */
  async add(threadId: string, shown: Omit<Shown, 'id'>, files: [string, string][]): Promise<Shown> {
    const size = files.reduce((total, [from]) => total + statSync(from).size, 0);
    if (size > MAX_SHOWN_BYTES) {
      throw new Error(`These files are ${Math.ceil(size / 1024 / 1024)} MB together; the limit is ${MAX_SHOWN_BYTES / 1024 / 1024} MB.`);
    }

    const id = await this.kept.shown.add(
      threadId,
      files.map(([from, name]) => ({ name, bytes: new Uint8Array(readFileSync(from)) }))
    );

    return { id, ...shown };
  }

  /** Answers a `com.mempengy.work.frame://` request. Only the names copied in are served. */
  async respond(url: string): Promise<Response> {
    let id = '';
    let name = '';
    try {
      const parsed = new URL(url);
      id = parsed.hostname;
      name = decodeURIComponent(parsed.pathname.slice(1));
    } catch {
      return new Response('Bad request', { status: 400 });
    }

    const raw = await this.kept.shown.file(id, name);
    if (!raw) {
      return new Response('Not found', { status: 404 });
    }

    const ext = extname(name).toLowerCase();
    let body: Buffer = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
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
  async prune(chatExists: (threadId: string) => boolean, stillShown: (id: string) => boolean | Promise<boolean>): Promise<void> {
    const gone: string[] = [];
    for (const { id, threadId } of await this.kept.shown.list()) {
      if (!chatExists(threadId) && !(await stillShown(id))) {
        gone.push(id);
      }
    }

    if (gone.length) {
      await this.kept.shown.remove(gone);
    }
  }
}
