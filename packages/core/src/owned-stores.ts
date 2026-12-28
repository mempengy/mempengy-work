import { createHash } from 'node:crypto';
import type { Synced } from './cluster';
import { join } from 'node:path';
import { currentOwnerId, isUnscopedNow, LOCAL_OWNER_ID } from './ownership';
import type { BlobRecord, BlobStore } from './storage/contracts/blob';

/**
 * A blob store where every object belongs to whoever stored it. Reads, streams, metadata and deletes of someone else's key answer as if
 * the key did not exist, so a guessed or leaked key opens nothing. Namespaced views inherit the rule.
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
export function ownerDirectory(dir: string, ownerId: string = currentOwnerId()): string {
  return ownerId === LOCAL_OWNER_ID ? dir : join(dir, 'users', createHash('sha256').update(ownerId).digest('hex').slice(0, 32));
}

/** How a scoped store follows a change another server made. `refresh` reads the store again; without it the store is dropped and opened afresh on next use. */
export interface StoreSync<Store> {
  synced: Synced;
  refresh?: (instance: Store) => void | Promise<void>;
}

/**
 * A store that belongs to whoever is asking, such as settings or connectors. Each user gets a store of their own under
 * `<dir>/users/<hash>`; the local user keeps `<dir>` itself, so nothing moves for the single-user server. `store` answers every call like
 * the plain store would, and its `changed` fires when anyone's store changes, so what is built from it is rebuilt. `all` lists the stores
 * opened so far, for shutdown.
 */
export function scopeStoreToOwner<
  Store extends { changed: { on(listener: () => void): () => void; emit(): void }; persisted?: { on(listener: () => void): () => void } }
>(dir: string, open: (dir: string) => Store, makeChanged: () => Store['changed'], sync?: StoreSync<Store>): { store: Store; all: () => Store[] } {
  const instances = new Map<string, Store>();
  const changed = makeChanged();
  const forOwner = (ownerId: string): Store => {
    let instance = instances.get(ownerId);
    if (!instance) {
      instance = open(ownerDirectory(dir, ownerId));
      instance.changed.on(() => changed.emit());
      // What is written to its files, changed for the agent or not, is what another server must read again.
      const announce = () => sync?.synced.announce({ ownerId });
      instance.changed.on(announce);
      instance.persisted?.on(announce);
      instances.set(ownerId, instance);
    }

    return instance;
  };

  // Another server changed a user's store (its files are shared): read it again here, and rebuild what is made from it.
  sync?.synced.listen(async (body) => {
    const instance = instances.get((body as { ownerId: string }).ownerId);
    if (instance && sync.refresh) {
      await sync.refresh(instance);
    } else if (instance) {
      instances.delete((body as { ownerId: string }).ownerId);
    }

    changed.emit();
  });

  const store = new Proxy({} as Store, {
    get: (_target, property) => {
      if (property === 'changed') {
        return changed;
      }

      const instance = forOwner(currentOwnerId());
      const value = Reflect.get(instance, property, instance);

      return typeof value === 'function' ? value.bind(instance) : value;
    },
    set: (_target, property, value) => Reflect.set(forOwner(currentOwnerId()), property, value)
  });

  return { store, all: () => [...instances.values()] };
}
