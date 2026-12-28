// Who is running a chat. One process at a time holds a chat's run lease; every taking raises its epoch, and each write the run makes
// is checked against it in the same transaction. A loop that lost the database for a while and came back therefore cannot write over
// the one that took over: its writes are refused, and it stops.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Transaction } from 'kysely';
import type { AppDatabase, AppDb } from './domains';
import { currentLease, type RunLease } from './run-lease-context';

export { currentLease, runWithLease, type RunLease } from './run-lease-context';

/** The chat's run is held by another process, which has renewed its lease recently enough. */
export class LeaseHeldError extends Error {
  override readonly name = 'LeaseHeldError';

  constructor(
    readonly threadId: string,
    readonly expiresAt: number
  ) {
    super('This chat is being run by another server right now. Try again in a moment.');
  }
}

/** The run's lease was taken over (or could not be renewed): it must stop and write nothing more. */
export class LeaseLostError extends Error {
  override readonly name = 'LeaseLostError';

  constructor(readonly threadId: string) {
    super('Another server has taken over this chat, so this run stopped.');
  }
}

/**
 * A name for this process that survives a restart, so a restarted server can take back the leases its earlier self held without
 * waiting for them to expire. A new machine or container, with no saved name, gets a new one.
 */
export function nodeIdIn(path: string): string {
  try {
    const saved = readFileSync(path, 'utf8').trim();
    if (saved) {
      return saved;
    }
  } catch {
    // None yet.
  }

  const created = randomUUID();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, created);

  return created;
}

export interface RunLeaseOptions {
  /** This process. */
  holderId: string;
  /** How long a lease lasts without being renewed. Another process may take it after that. */
  ttlMs?: number;
  now?: () => number;
}

export interface HeldLease extends RunLease {
  /** Lets go. Safe to call twice. */
  release(): Promise<void>;
}

export class RunLeases {
  readonly holderId: string;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly takenListeners: ((threadId: string, epoch: number) => void)[] = [];

  constructor(
    private readonly db: AppDb,
    options: RunLeaseOptions
  ) {
    this.holderId = options.holderId;
    this.ttlMs = options.ttlMs ?? 30_000;
    this.now = options.now ?? Date.now;
  }

  /**
   * Takes the chat's lease and returns its new epoch. Allowed when nobody holds it, when the last holder let go or let it expire, and when
   * this process held it before (it is the same process after a restart). Throws `LeaseHeldError` otherwise.
   */
  async acquire(threadId: string): Promise<number> {
    const now = this.now();
    const expiresAt = now + this.ttlMs;
    const row = await this.db.selectFrom('run_leases').selectAll().where('thread_id', '=', threadId).executeTakeFirst();
    if (!row) {
      try {
        await this.db.insertInto('run_leases').values({ thread_id: threadId, holder_id: this.holderId, epoch: 1, expires_at: expiresAt }).execute();

        return 1;
      } catch {
        const winner = await this.db.selectFrom('run_leases').select('expires_at').where('thread_id', '=', threadId).executeTakeFirst();
        throw new LeaseHeldError(threadId, Number(winner?.expires_at ?? expiresAt));
      }
    }

    const isFree = row.holder_id === '' || row.holder_id === this.holderId || Number(row.expires_at) <= now;
    if (!isFree) {
      throw new LeaseHeldError(threadId, Number(row.expires_at));
    }

    const epoch = Number(row.epoch) + 1;
    // Only if nobody took it between the read and now.
    const taken = await this.db
      .updateTable('run_leases')
      .set({ holder_id: this.holderId, epoch, expires_at: expiresAt })
      .where('thread_id', '=', threadId)
      .where('epoch', '=', Number(row.epoch))
      .executeTakeFirst();
    if (Number(taken.numUpdatedRows) === 0) {
      throw new LeaseHeldError(threadId, expiresAt);
    }

    return epoch;
  }

  /** Extends the lease. False when it is no longer this run's: someone took it over. */
  async renew(lease: RunLease): Promise<boolean> {
    const result = await this.db
      .updateTable('run_leases')
      .set({ expires_at: this.now() + this.ttlMs })
      .where('thread_id', '=', lease.threadId)
      .where('epoch', '=', lease.epoch)
      .where('holder_id', '=', this.holderId)
      .executeTakeFirst();

    return Number(result.numUpdatedRows) > 0;
  }

  /** Lets go of the lease, keeping its epoch: the next holder's is higher, and a late write of this run is still this run's. */
  async release(lease: RunLease): Promise<void> {
    await this.db
      .updateTable('run_leases')
      .set({ holder_id: '', expires_at: 0 })
      .where('thread_id', '=', lease.threadId)
      .where('epoch', '=', lease.epoch)
      .where('holder_id', '=', this.holderId)
      .execute();
  }

  /**
   * Takes the lease and keeps it renewed while the run goes on. `onLost` is called, once, when a renewal shows someone else has it, or
   * when the database cannot be reached for as long as the lease lasts (after that another process may take it).
   */
  async hold(threadId: string, onLost: () => void): Promise<HeldLease> {
    const lease = { threadId, epoch: await this.acquire(threadId) };
    for (const listener of this.takenListeners) {
      listener(threadId, lease.epoch);
    }

    let isDone = false;
    let lastRenewedAt = this.now();
    const lose = () => {
      if (!isDone) {
        isDone = true;
        clearInterval(timer);
        onLost();
      }
    };

    const timer = setInterval(
      () => {
        void this.renew(lease).then(
          (isHeld) => {
            if (isHeld) {
              lastRenewedAt = this.now();
            } else {
              lose();
            }
          },
          () => {
            if (this.now() - lastRenewedAt >= this.ttlMs) {
              lose();
            }
          }
        );
      },
      Math.max(10, Math.floor(this.ttlMs / 3))
    );
    timer.unref();

    return {
      ...lease,
      release: async () => {
        if (isDone) {
          return;
        }

        isDone = true;
        clearInterval(timer);
        await this.release(lease).catch(() => undefined);
      }
    };
  }

  /** Calls `listener` each time this process takes a chat's lease, with the new epoch. */
  onTaken(listener: (threadId: string, epoch: number) => void): void {
    this.takenListeners.push(listener);
  }

  /** The process that holds a live lease on the chat, when it is not this one. */
  async holderElsewhere(threadId: string): Promise<string | undefined> {
    const row = await this.db.selectFrom('run_leases').selectAll().where('thread_id', '=', threadId).executeTakeFirst();

    return row && row.holder_id !== '' && row.holder_id !== this.holderId && Number(row.expires_at) > this.now() ? row.holder_id : undefined;
  }

  /** Whether another process holds a live lease on the chat. */
  async isHeldElsewhere(threadId: string): Promise<boolean> {
    const row = await this.db.selectFrom('run_leases').selectAll().where('thread_id', '=', threadId).executeTakeFirst();

    return !!row && row.holder_id !== '' && row.holder_id !== this.holderId && Number(row.expires_at) > this.now();
  }
}

/**
 * Refuses, before a write that cannot be put in one transaction with the check, if the current run no longer holds the chat. Weaker than
 * `fenced`: a takeover between the check and the write is not caught. For stores whose writes are several statements.
 */
export async function assertHeld(db: AppDb, threadId: string): Promise<void> {
  const lease = currentLease();
  if (!lease || lease.threadId !== threadId) {
    return;
  }

  const row = await db.selectFrom('run_leases').select('epoch').where('thread_id', '=', threadId).executeTakeFirst();
  if (!row || Number(row.epoch) !== lease.epoch) {
    throw new LeaseLostError(threadId);
  }
}

/**
 * Does `work` in a transaction that first checks the current run still holds the chat's lease, and holds the lease row for the length
 * of the transaction so a takeover waits for it. Outside a run (a person's own action), or for another chat's rows, it is a plain
 * transaction. Throws `LeaseLostError` when a newer run has taken the chat.
 */
export async function fenced<Result>(db: AppDb, threadId: string, work: (tx: Transaction<AppDatabase>) => Promise<Result>): Promise<Result> {
  const lease = currentLease();

  return db.transaction().execute(async (tx) => {
    if (lease && lease.threadId === threadId) {
      // A write to the row both checks the epoch and takes the row's lock, on every engine.
      const checked = await tx
        .updateTable('run_leases')
        .set({ epoch: lease.epoch })
        .where('thread_id', '=', threadId)
        .where('epoch', '=', lease.epoch)
        .executeTakeFirst();
      if (Number(checked.numUpdatedRows) === 0) {
        throw new LeaseLostError(threadId);
      }
    }

    return work(tx);
  });
}
