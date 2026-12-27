/**
 * Keeps what `show_image` and `show_frame` put in the chat, and serves it on the app's sandboxed page scheme.
 * Binary assets live in the configured `BlobStore` and bundle metadata lives in the feature's own database.
 */
import { readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { CONTENT_TYPES, frameCsp, type BlobStore, type FeatureDb } from '@mempengy/feature-api/main';
import type { Shown } from '@mempengy/shared/features/visuals/common/shown';

export const MAX_SHOWN_BYTES = 25 * 1024 * 1024;

const ID = /^[0-9a-f-]{36}$/;

/** Tells the app how tall the page is. */
const SIZER = `<script>(()=>{const send=()=>{const b=document.body;if(b)parent.postMessage({pengyHeight:Math.ceil(b.getBoundingClientRect().height)+16},'*')};addEventListener('load',()=>{send();new ResizeObserver(send).observe(document.body)})})()</script>`;

export interface VisualsShownTable {
  id: string;
  thread_id: string;
  files_json: string;
  created_at: number;
}

export interface VisualsDatabase {
  visuals_shown: VisualsShownTable;
}

export class ShownStore {
  constructor(
    private readonly db: FeatureDb<VisualsDatabase>,
    private readonly blobs: BlobStore,
    private readonly ownerId = 'local'
  ) {}

  /** Copies the files into BlobStore. `files` are [real path, name to serve it under]. */
  async add(threadId: string, shown: Omit<Shown, 'id'>, files: [string, string][]): Promise<Shown> {
    const size = files.reduce((total, [from]) => total + statSync(from).size, 0);
    if (size > MAX_SHOWN_BYTES) {
      throw new Error(`These files are ${Math.ceil(size / 1024 / 1024)} MB together; the limit is ${MAX_SHOWN_BYTES / 1024 / 1024} MB.`);
    }

    const id = randomUUID();
    const fileMap: Record<string, string> = {};
    const uploadedKeys: string[] = [];
    try {
      for (const [from, name] of files) {
        const ext = extname(name).toLowerCase();
        const bytes = new Uint8Array(readFileSync(from));
        const blobKey = await this.blobs.put(bytes, {
          ownerId: this.ownerId,
          contentType: CONTENT_TYPES[ext] ?? 'application/octet-stream',
          filename: name
        });
        fileMap[name] = blobKey;
        uploadedKeys.push(blobKey);
      }

      await this.db.kysely
        .insertInto('visuals_shown')
        .values({
          id,
          thread_id: threadId,
          files_json: JSON.stringify(fileMap),
          created_at: Date.now()
        })
        .execute();
    } catch (error) {
      await Promise.all(uploadedKeys.map((key) => this.blobs.delete(key).catch(() => undefined)));
      throw error;
    }

    return { id, ...shown };
  }

  private async filesOf(id: string): Promise<Record<string, string> | undefined> {
    if (!ID.test(id)) {
      return undefined;
    }

    const row = await this.db.kysely.selectFrom('visuals_shown').select('files_json').where('id', '=', id).executeTakeFirst();
    if (!row) {
      return undefined;
    }

    try {
      return JSON.parse(row.files_json) as Record<string, string>;
    } catch {
      return undefined;
    }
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

    const files = await this.filesOf(id);
    const blobKey = files?.[name];
    if (!blobKey) {
      return new Response('Not found', { status: 404 });
    }

    const raw = await this.blobs.get(blobKey);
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
    const rows = await this.db.kysely.selectFrom('visuals_shown').select(['id', 'thread_id', 'files_json']).execute();
    for (const row of rows) {
      if (!chatExists(row.thread_id) && !(await stillShown(row.id))) {
        let blobKeys: string[] = [];
        try {
          blobKeys = Object.values(JSON.parse(row.files_json) as Record<string, string>);
        } catch {
          blobKeys = [];
        }

        await Promise.all(blobKeys.map((key) => this.blobs.delete(key).catch(() => undefined)));
        await this.db.kysely.deleteFrom('visuals_shown').where('id', '=', row.id).execute();
      }
    }
  }
}
