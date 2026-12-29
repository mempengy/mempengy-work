import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { currentOwnerId, isUnscopedNow, LOCAL_OWNER_ID } from './ownership';
import type { BlobRecord, BlobStore } from './storage/contracts/blob';

/**
 * A blob store where every object belongs to whoever stored it. Reads, streams, metadata and deletes of someone else's key answer as if
 * the key did not exist, so a guessed or leaked key opens nothing. Namespaced views inherit the rule. `size` and `clear` are passed on:
 * the store beneath must keep them to the asking user, as the ledger-keeping one does (`trackBlobs`), which every app puts there.
 */
export function scopeBlobsToOwner(store: BlobStore): BlobStore {
  const isMine = (record: BlobRecord | null): record is BlobRecord => Boolean(record) && (isUnscopedNow() || record!.ownerId === currentOwnerId());
  const mine = async (key: string) => (isMine(await store.meta(key)) ? key : undefined);

  return {
    put: (bytes, meta) => store.put(bytes, { ...meta, ownerId: currentOwnerId() }),
    get: async (key) => ((await mine(key)) ? store.get(key) : null),
    stream: async (key) => ((await mine(key)) ? store.stream(key) : null),
    meta: async (key) => {
      const record = await store.meta(key);

      return isMine(record) ? record : null;
    },
    delete: async (key) => {
      if (await mine(key)) {
        await store.delete(key);
      }
    },
    size: () => store.size(),
    clear: () => store.clear(),
    scope: (namespace) => scopeBlobsToOwner(store.scope(namespace))
  };
}

/** The folder under `dir` that is one user's own. The local user keeps `dir` itself, so nothing moves for the single-user server. */
export function ownerDirectory(dir: string, ownerId: string): string {
  return ownerId === LOCAL_OWNER_ID ? dir : join(dir, 'users', createHash('sha256').update(ownerId).digest('hex').slice(0, 32));
}
