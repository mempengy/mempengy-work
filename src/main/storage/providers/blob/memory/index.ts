import { randomUUID } from 'node:crypto';
import type { BlobMeta, BlobProvider, BlobRecord, BlobStore } from '../../../contracts/blob';

function validateNamespace(namespace: string): string {
  const cleaned = namespace.trim();
  if (!/^[a-z0-9:_-]+$/i.test(cleaned)) {
    throw new Error(`Invalid blob namespace: "${namespace}"`);
  }

  return cleaned;
}

/** In-memory BlobStore used by unit tests and `memory:` URLs, with isolated namespace scoping. */
export class MemoryBlobStore implements BlobStore {
  constructor(
    private readonly entries = new Map<string, { data: Uint8Array; record: BlobRecord }>(),
    private readonly prefix = ''
  ) {}

  private internalKey(blobKey: string): string {
    return this.prefix ? `${this.prefix}/${blobKey}` : blobKey;
  }

  scope(namespace: string): BlobStore {
    const segment = validateNamespace(namespace);
    const nextPrefix = this.prefix ? `${this.prefix}/${segment}` : segment;

    return new MemoryBlobStore(this.entries, nextPrefix);
  }

  async put(data: Uint8Array, meta: BlobMeta): Promise<string> {
    const key = randomUUID();
    const copy = new Uint8Array(data);
    this.entries.set(this.internalKey(key), {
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
    const entry = this.entries.get(this.internalKey(blobKey));

    return entry ? new Uint8Array(entry.data) : null;
  }

  async stream(blobKey: string): Promise<ReadableStream<Uint8Array> | null> {
    const entry = this.entries.get(this.internalKey(blobKey));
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
    return this.entries.get(this.internalKey(blobKey))?.record ?? null;
  }

  async delete(blobKey: string): Promise<void> {
    this.entries.delete(this.internalKey(blobKey));
  }

  async size(): Promise<number> {
    const prefix = this.prefix ? `${this.prefix}/` : '';
    let total = 0;
    for (const [key, entry] of this.entries) {
      if (!prefix || key.startsWith(prefix)) {
        total += entry.record.size;
      }
    }

    return total;
  }

  async clear(): Promise<void> {
    if (!this.prefix) {
      this.entries.clear();

      return;
    }

    const prefix = `${this.prefix}/`;
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }
}

export class MemoryBlobProvider implements BlobProvider {
  readonly id = 'memory';
  readonly schemes = ['memory:'] as const;

  async open(_url: string): Promise<BlobStore> {
    return new MemoryBlobStore();
  }
}
