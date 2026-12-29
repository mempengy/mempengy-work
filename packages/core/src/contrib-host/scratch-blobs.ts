// Blobs held only while the process runs, for a host that has nowhere to keep them. The storage layer's providers are reached through its
// registry, which brings every database with it, and a user's container imports none.
import { randomUUID } from 'node:crypto';
import type { BlobRecord, BlobStore } from '../storage/contracts/blob';

type Entries = Map<string, { bytes: Uint8Array; record: BlobRecord }>;

function viewOf(entries: Entries, prefix: string): BlobStore {
  const isWithin = (key: string) => key.startsWith(prefix);
  const find = (key: string) => entries.get(`${prefix}${key}`);
  const store: BlobStore = {
    scope: (namespace) => viewOf(entries, `${prefix}${namespace}/`),
    async put(bytes, meta) {
      const key = randomUUID();
      entries.set(`${prefix}${key}`, { bytes: new Uint8Array(bytes), record: { ...meta, key, size: bytes.byteLength, createdAt: Date.now() } });

      return key;
    },
    async get(key) {
      const entry = find(key);

      return entry ? new Uint8Array(entry.bytes) : null;
    },
    async stream(key) {
      const bytes = await store.get(key);

      return bytes && new Blob([new Uint8Array(bytes)]).stream();
    },
    meta: async (key) => find(key)?.record ?? null,
    delete: async (key) => void entries.delete(`${prefix}${key}`),
    size: async () => [...entries].reduce((total, [key, { record }]) => total + (isWithin(key) ? record.size : 0), 0),
    async clear() {
      [...entries.keys()].filter(isWithin).forEach((key) => entries.delete(key));
    }
  };

  return store;
}

export const createScratchBlobs = (): BlobStore => viewOf(new Map(), '');
