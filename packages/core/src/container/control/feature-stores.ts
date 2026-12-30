// The per-call stores and document snapshot for the window request being answered, so handlers and features are constructed once
// instead of per request, and concurrent calls for the same user never share mutable document buffers.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { SessionStore } from '../../sessions';
import type { ThreadStore } from '../../threads';
import type { TranscriptStore } from '../../transcript-store';
import type { createUserStores } from '../../boot/stores';
import type { Rows } from './document-rows';

export interface CallStoreSet {
  threads: ThreadStore;
  transcripts: TranscriptStore;
  sessions: SessionStore;
  stores: ReturnType<typeof createUserStores>;
  rows: Rows;
  queueWrite: (save: () => Promise<unknown>) => void;
}

/** Proxies method/property access to the active request's store instance from `AsyncLocalStorage`. */
export function scopedStore<Store extends object>(resolve: () => Store): Store {
  return new Proxy({} as Store, {
    get(_target, property) {
      const store = resolve();
      const value = Reflect.get(store, property, store);

      return typeof value === 'function' ? value.bind(store) : value;
    }
  });
}

export class CallStores {
  private readonly current = new AsyncLocalStorage<CallStoreSet>();

  run<Result>(stores: CallStoreSet, work: () => Result): Result {
    return this.current.run(stores, work);
  }

  currentOrUndefined(): CallStoreSet | undefined {
    return this.current.getStore();
  }

  get(): CallStoreSet {
    const stores = this.current.getStore();
    if (!stores) {
      throw new Error('No call is being answered.');
    }

    return stores;
  }
}
