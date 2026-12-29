// A sign-in is renewed once for all who wait for it, on all servers: a refresh token used twice can end the sign-in. A row says who
// is renewing, so no transaction stays open while the other service is asked.
import { randomUUID } from 'node:crypto';
import type { AppDb } from '../../domains';
import { runAsOwner } from '../../ownership';

/** Longer than any renewal takes: its requests are given up long before. */
const LOCK_MS = 60_000;
const POLL_MS = 100;

export interface Renewal<Value> {
  read(): Promise<Value | undefined>;
  /** Whether what was read still has to be renewed. */
  isStale(value: Value): boolean;
  /** Asks the other service and saves what it answered. Returns what holds afterwards. */
  renew(value: Value): Promise<Value | undefined>;
}

export class Renewals {
  private readonly running = new Map<string, Promise<unknown>>();

  constructor(
    private readonly db: AppDb,
    private readonly lockMs = LOCK_MS
  ) {}

  /** What is stored under `name` once it no longer has to be renewed. */
  run<Value>(ownerId: string, name: string, renewal: Renewal<Value>): Promise<Value | undefined> {
    const key = JSON.stringify([ownerId, name]);
    let running = this.running.get(key) as Promise<Value | undefined> | undefined;
    if (!running) {
      running = this.renewLocked(ownerId, name, renewal).finally(() => this.running.delete(key));
      this.running.set(key, running);
    }

    return running;
  }

  private async renewLocked<Value>(ownerId: string, name: string, renewal: Renewal<Value>): Promise<Value | undefined> {
    const holder = randomUUID();
    const deadline = Date.now() + this.lockMs + 5000;
    for (;;) {
      const current = await renewal.read();
      if (current === undefined || !renewal.isStale(current) || Date.now() > deadline) {
        return current;
      }

      if (await this.lock(ownerId, name, holder)) {
        try {
          // Read again under the lock: the one before may just have finished.
          const latest = await renewal.read();

          return latest === undefined || !renewal.isStale(latest) ? latest : await renewal.renew(latest);
        } finally {
          await this.unlock(ownerId, name, holder);
        }
      }

      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }

  private lock(ownerId: string, name: string, holder: string): Promise<boolean> {
    return runAsOwner(ownerId, async () => {
      const now = Date.now();
      const lock = { holder, expires_at: now + this.lockMs };
      const result = await this.db
        .insertInto('renewal_locks')
        .values({ owner_id: ownerId, name, ...lock })
        .onConflict((conflict) => conflict.columns(['owner_id', 'name']).doUpdateSet(lock).where('renewal_locks.expires_at', '<', now))
        .executeTakeFirst();

      return Number(result.numInsertedOrUpdatedRows ?? 0) > 0;
    });
  }

  private unlock(ownerId: string, name: string, holder: string): Promise<unknown> {
    return runAsOwner(ownerId, () => this.db.deleteFrom('renewal_locks').where('name', '=', name).where('holder', '=', holder).execute());
  }
}
