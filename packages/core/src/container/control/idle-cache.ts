// A bounded, idle-evicting per-user cache for control-plane replicas so memory stays O(active users) instead of growing forever.

const DEFAULT_IDLE_MS = 10 * 60_000;

interface Entry<Value> {
  promise: Promise<Value>;
  lastUsedAt: number;
  inFlight: number;
}

export interface IdleCacheOptions<Value> {
  idleMs?: number;
  now?: () => number;
  dispose?: (value: Value) => Promise<void> | void;
}

export class IdleCache<Value> {
  private readonly entries = new Map<string, Entry<Value>>();
  private readonly idleMs: number;
  private readonly now: () => number;
  private readonly dispose?: (value: Value) => Promise<void> | void;

  constructor(options: IdleCacheOptions<Value> = {}) {
    this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
    this.now = options.now ?? Date.now;
    this.dispose = options.dispose;
  }

  /** Gets or opens the entry for `key`, tracking active callers so an entry is never evicted mid-use. */
  async use<Result>(key: string, open: () => Promise<Value>, work: (value: Value) => Promise<Result>): Promise<Result> {
    const entry = this.entryFor(key, open);
    entry.inFlight++;
    entry.lastUsedAt = this.now();
    try {
      const value = await entry.promise;

      return await work(value);
    } finally {
      entry.inFlight--;
      entry.lastUsedAt = this.now();
    }
  }

  /** Gets or opens the entry for `key` directly (updates `lastUsedAt`). */
  get(key: string, open: () => Promise<Value>): Promise<Value> {
    const entry = this.entryFor(key, open);
    entry.lastUsedAt = this.now();

    return entry.promise;
  }

  /** Evicts entries that have been idle for at least `idleMs` with no in-flight callers. */
  async sweep(): Promise<void> {
    const cutoff = this.now() - this.idleMs;
    const toDispose: Promise<Value>[] = [];
    for (const [key, entry] of this.entries) {
      if (entry.inFlight === 0 && entry.lastUsedAt <= cutoff) {
        this.entries.delete(key);
        toDispose.push(entry.promise);
      }
    }

    await this.disposeAll(toDispose);
  }

  /** Closes and clears every cached entry on server shutdown. */
  async close(): Promise<void> {
    const all = [...this.entries.values()].map((entry) => entry.promise);
    this.entries.clear();
    await this.disposeAll(all);
  }

  get size(): number {
    return this.entries.size;
  }

  private entryFor(key: string, open: () => Promise<Value>): Entry<Value> {
    let entry = this.entries.get(key);
    if (!entry) {
      const promise = open();
      entry = { promise, lastUsedAt: this.now(), inFlight: 0 };
      this.entries.set(key, entry);
      // A failed opening is removed so the next caller tries again.
      promise.catch(() => {
        if (this.entries.get(key) === entry) {
          this.entries.delete(key);
        }
      });
    }

    return entry;
  }

  private async disposeAll(promises: Promise<Value>[]): Promise<void> {
    if (!this.dispose) {
      return;
    }

    for (const promise of promises) {
      try {
        await this.dispose(await promise);
      } catch {
        // Ignore entries that failed to open or dispose during cleanup.
      }
    }
  }
}
