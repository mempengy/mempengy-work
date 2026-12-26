import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { join } from 'node:path';
import type { BlobMeta, BlobRecord, BlobStore } from './blob-store';

const BLOB_KEY = /^[0-9a-f-]{36}$/;

/** Filesystem BlobStore with atomic writes and strict key validation (used by Desktop and single-user Server). */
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
}
