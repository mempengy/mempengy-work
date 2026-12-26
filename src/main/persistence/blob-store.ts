import { randomUUID } from 'node:crypto';

export interface BlobMeta {
  contentType: string;
  ownerId: string;
  filename?: string;
}

export interface BlobRecord extends BlobMeta {
  key: string;
  size: number;
  createdAt: number;
}

/** Storage backend for large binary objects (Office files, attachments, exports). */
export interface BlobStore {
  put(data: Uint8Array, meta: BlobMeta): Promise<string>;
  get(blobKey: string): Promise<Uint8Array | null>;
  stream(blobKey: string): Promise<ReadableStream<Uint8Array> | null>;
  meta(blobKey: string): Promise<BlobRecord | null>;
  delete(blobKey: string): Promise<void>;
}

/** In-memory BlobStore used by default in unit tests when no filesystem store is supplied. */
export class InMemoryBlobStore implements BlobStore {
  private readonly entries = new Map<string, { data: Uint8Array; record: BlobRecord }>();

  async put(data: Uint8Array, meta: BlobMeta): Promise<string> {
    const key = randomUUID();
    const copy = new Uint8Array(data);
    this.entries.set(key, {
      data: copy,
      record: {
        key,
        ownerId: meta.ownerId,
        contentType: meta.contentType,
        ...(meta.filename ? { filename: meta.filename } : {}),
        size: copy.byteLength,
        createdAt: Date.now()
      }
    });

    return key;
  }

  async get(blobKey: string): Promise<Uint8Array | null> {
    const entry = this.entries.get(blobKey);

    return entry ? new Uint8Array(entry.data) : null;
  }

  async stream(blobKey: string): Promise<ReadableStream<Uint8Array> | null> {
    const entry = this.entries.get(blobKey);
    if (!entry) {
      return null;
    }

    const copy = new Uint8Array(entry.data);

    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(copy);
        controller.close();
      }
    });
  }

  async meta(blobKey: string): Promise<BlobRecord | null> {
    return this.entries.get(blobKey)?.record ?? null;
  }

  async delete(blobKey: string): Promise<void> {
    this.entries.delete(blobKey);
  }
}
