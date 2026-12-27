import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { BlobMeta, BlobOpenOptions, BlobProvider, BlobRecord, BlobStore } from '../../../contracts/blob';

const BLOB_KEY = /^[0-9a-f-]{36}$/;

function validateNamespace(namespace: string): string {
  const cleaned = namespace.trim();
  if (!/^[a-z0-9:_-]+$/i.test(cleaned)) {
    throw new Error(`Invalid blob namespace: "${namespace}"`);
  }

  return cleaned.replaceAll(':', '-');
}

/** Filesystem BlobStore with atomic writes, strict key validation, and directory-based scoping. */
export class LocalBlobStore implements BlobStore {
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  private assertKey(blobKey: string): boolean {
    return BLOB_KEY.test(blobKey);
  }

  private dataPath(blobKey: string): string {
    return join(this.dir, blobKey);
  }

  private metaPath(blobKey: string): string {
    return join(this.dir, `${blobKey}.meta.json`);
  }

  scope(namespace: string): BlobStore {
    return new LocalBlobStore(join(this.dir, validateNamespace(namespace)));
  }

  async put(data: Uint8Array, meta: BlobMeta): Promise<string> {
    const key = randomUUID();
    const record: BlobRecord = {
      key,
      ownerId: meta.ownerId,
      contentType: meta.contentType,
      ...(meta.filename ? { filename: meta.filename } : {}),
      size: data.byteLength,
      createdAt: Date.now()
    };

    const dataTmp = `${this.dataPath(key)}.tmp`;
    const metaTmp = `${this.metaPath(key)}.tmp`;
    writeFileSync(dataTmp, data);
    renameSync(dataTmp, this.dataPath(key));
    writeFileSync(metaTmp, JSON.stringify(record));
    renameSync(metaTmp, this.metaPath(key));

    return key;
  }

  async get(blobKey: string): Promise<Uint8Array | null> {
    if (!this.assertKey(blobKey) || !existsSync(this.dataPath(blobKey))) {
      return null;
    }

    return new Uint8Array(readFileSync(this.dataPath(blobKey)));
  }

  async stream(blobKey: string): Promise<ReadableStream<Uint8Array> | null> {
    if (!this.assertKey(blobKey) || !existsSync(this.dataPath(blobKey))) {
      return null;
    }

    return Readable.toWeb(createReadStream(this.dataPath(blobKey))) as ReadableStream<Uint8Array>;
  }

  async meta(blobKey: string): Promise<BlobRecord | null> {
    if (!this.assertKey(blobKey) || !existsSync(this.metaPath(blobKey))) {
      return null;
    }

    try {
      return JSON.parse(readFileSync(this.metaPath(blobKey), 'utf8')) as BlobRecord;
    } catch {
      return null;
    }
  }

  async delete(blobKey: string): Promise<void> {
    if (!this.assertKey(blobKey)) {
      return;
    }

    rmSync(this.dataPath(blobKey), { force: true });
    rmSync(this.metaPath(blobKey), { force: true });
  }

  async size(): Promise<number> {
    const measure = (target: string): number => {
      try {
        const stats = statSync(target);
        if (!stats.isDirectory()) {
          return stats.size;
        }

        return readdirSync(target).reduce((total, name) => total + measure(join(target, name)), 0);
      } catch {
        return 0;
      }
    };

    return measure(this.dir);
  }

  async clear(): Promise<void> {
    rmSync(this.dir, { recursive: true, force: true });
    mkdirSync(this.dir, { recursive: true });
  }
}

function resolveLocalDir(url: string, options?: BlobOpenOptions): string {
  if (url.startsWith('file://')) {
    return fileURLToPath(url);
  }

  const raw = url.slice('file:'.length);
  if (raw) {
    return raw;
  }

  if (options?.defaultDir) {
    return options.defaultDir;
  }

  throw new Error('Local blob provider requires a directory path.');
}

export class LocalBlobProvider implements BlobProvider {
  readonly id = 'local';
  readonly schemes = ['file:'] as const;

  async open(url: string, options?: BlobOpenOptions): Promise<BlobStore> {
    return new LocalBlobStore(resolveLocalDir(url, options));
  }
}
