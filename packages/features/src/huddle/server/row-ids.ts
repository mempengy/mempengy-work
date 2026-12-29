// Numbers for the huddle's messages, questions and inbox entries. Every user's rows share one table per kind, and several processes
// may write at once, so a number counted from "my own highest row" would be taken twice. The database hands out whole blocks
// instead (one auto-numbered row each), and ids are then taken from a block without waiting, as the synchronous run hooks need.
import { insertReturningId, type FeatureDb } from '@mempengy/feature-api/main';
import type { HuddleDatabase } from './db-types';

/** How many ids one block holds. */
export const ID_BLOCK_SIZE = 256;

/** Above every id that was counted from a table's own highest row, so that rows written before blocks existed keep their numbers. */
export const ID_FLOOR = 100_000_000;

/** The id columns are 32-bit integers on Postgres. */
const ID_CEILING = 2_147_483_647;

/** The next block is fetched in the background when this few ids are left. */
const LOW_WATER = ID_BLOCK_SIZE / 2;

export class IdBlocks {
  /** The unused part of each block held, oldest first: `[next, end)`. */
  private readonly ranges: { next: number; end: number }[] = [];
  private refill: Promise<void> | undefined;
  private isClosed = false;

  constructor(private readonly db: FeatureDb<HuddleDatabase>) {}

  private available(): number {
    return this.ranges.reduce((total, { next, end }) => total + end - next, 0);
  }

  private async reserveBlock(): Promise<void> {
    const insert = this.db.kysely.insertInto('huddle_id_blocks').values({ reserved_at: Date.now() } as never);
    const block = await insertReturningId(this.db.kysely, insert);
    const next = ID_FLOOR + (block - 1) * ID_BLOCK_SIZE;
    if (next + ID_BLOCK_SIZE > ID_CEILING) {
      throw new Error('The huddle has no numbers left for new messages.');
    }

    this.ranges.push({ next, end: next + ID_BLOCK_SIZE });
  }

  private reserveOnce(): Promise<void> {
    this.refill ??= this.reserveBlock().finally(() => {
      this.refill = undefined;
    });

    return this.refill;
  }

  /** Waits until at least `count` ids can be taken without waiting. */
  async ensure(count: number): Promise<void> {
    while (!this.isClosed && this.available() < count) {
      await this.reserveOnce();
    }
  }

  take(): number {
    const range = this.ranges[0];
    if (!range) {
      throw new Error('The huddle has no numbers ready for new messages. Try again in a moment.');
    }

    const id = range.next++;
    if (range.next === range.end) {
      this.ranges.shift();
    }

    if (!this.isClosed && this.available() < LOW_WATER) {
      // A failure is tried again at the next id taken, and by `ensure`.
      void this.reserveOnce().catch((error) => console.warn('[huddle] Could not reserve ids:', error));
    }

    return id;
  }

  async close(): Promise<void> {
    this.isClosed = true;
    await this.refill?.catch(() => undefined);
  }
}
