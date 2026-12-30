// Per-request context for startup-built control-plane handlers, so core handlers are built once at server boot and
// concurrent requests for the same user never share mutable buffers or store caches.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { McpManager } from '../../agent/mcp';
import type { ProviderAuthManager, ProviderRegistry } from '../../agent/providers';
import type { createUserStores } from '../../boot/stores';
import type { ProviderConnections } from '../../provider-connections';
import type { SessionStore } from '../../sessions';
import type { Settings } from '../../settings';
import type { ThreadStore } from '../../threads';
import type { TranscriptStore } from '../../transcript-store';
import type { Rows } from './document-rows';
import type { ControlPlugins } from './plugins';
import type { ControlSkills } from './skills';

export interface CallStoreSet {
  ownerId: string;
  rows: Rows;
  queueWrite: (save: () => Promise<unknown>) => void;
  settings: Settings;
  providers: ProviderRegistry;
  providerAuth: ProviderAuthManager;
  connections: ProviderConnections;
  mcp: McpManager;
  skills: ControlSkills;
  plugins: ControlPlugins;
  threads: ThreadStore;
  transcripts: TranscriptStore;
  sessions: SessionStore;
  stores: ReturnType<typeof createUserStores>;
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
