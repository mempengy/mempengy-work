import type { Transaction } from 'kysely';
import type { FeatureDb } from '@mempengy/feature-api/main';
import { dropChatData, exportHuddleData, type Exported } from './data';
import type { HuddleDatabase } from './db-types';
import { IdBlocks } from './row-ids';

type Write = (tx: Transaction<HuddleDatabase>) => Promise<unknown>;

/** Synchronous run hooks read the hydrated records. A single writer commits each operation in order. */
export class HuddleRecords {
  private pending: Promise<void> = Promise.resolve();
  private failure: unknown;
  private readonly counters = { messages: 0, questions: 0, inbox: 0 };
  /** Absent in records made directly (tests), which have one writer and count from their own highest row. */
  private blocks: IdBlocks | undefined;
  private pendingWrites = 0;
  private isClosed = false;

  constructor(
    readonly db: FeatureDb<HuddleDatabase>,
    public rows: Exported
  ) {
    this.resetCounters();
  }

  static async open(db: FeatureDb<HuddleDatabase>) {
    const records = new HuddleRecords(db, await exportHuddleData(db));
    records.blocks = new IdBlocks(db);
    await records.blocks.ensure(1);

    return records;
  }

  private resetCounters() {
    for (const table of ['messages', 'questions', 'inbox'] as const) {
      this.counters[table] = this.rows[table].at(-1)?.id ?? 0;
    }
  }

  nextId(table: keyof typeof this.counters) {
    return this.blocks ? this.blocks.take() : ++this.counters[table];
  }

  /** Waits until this many new ids can be taken at once, for work that adds many rows in one go. */
  async reserveIds(count: number) {
    await this.blocks?.ensure(count);
  }

  /** Whether a write has not reached the database yet. */
  hasPendingWrites() {
    return this.pendingWrites > 0;
  }

  /** Writes out what waits and takes no more: the user's container is closing. */
  async close() {
    this.isClosed = true;
    await this.pending;
    await this.blocks?.close();
  }

  write(work: Write) {
    if (this.isClosed) {
      return;
    }

    if (this.failure) {
      throw this.failure;
    }

    this.pendingWrites += 1;
    this.pending = this.pending
      .then(async () => {
        if (!this.failure) {
          await this.db.transaction(async (tx) => {
            await work(tx);
          });
        }
      })
      .catch((error) => {
        this.failure = error;
      })
      .finally(() => {
        this.pendingWrites -= 1;
      });
  }

  async flush() {
    await this.pending;
    if (this.failure) {
      throw this.failure;
    }
  }

  async drop(threadId: string) {
    await this.flush();
    await dropChatData(this.db, threadId);
    await this.reload();
  }

  async reload() {
    await this.flush();
    this.rows = await exportHuddleData(this.db);
    this.resetCounters();
  }
}
