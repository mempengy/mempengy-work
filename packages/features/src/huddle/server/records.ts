import type { HuddleData } from '../data/operations';
import { IdBlocks } from '../data/row-ids';
import type { Exported } from '../data/rows';

/** Synchronous run hooks read the hydrated records. A single writer sends each change on, in order. */
export class HuddleRecords {
  private pending: Promise<void> = Promise.resolve();
  private failure: unknown;
  private readonly counters = { messages: 0, questions: 0, inbox: 0 };
  /** Absent in records made directly (tests), which have one writer and count from their own highest row. */
  private blocks: IdBlocks | undefined;
  private pendingWrites = 0;
  private isClosed = false;

  constructor(
    readonly kept: HuddleData,
    public rows: Exported
  ) {
    this.resetCounters();
  }

  static async open(kept: HuddleData) {
    const records = new HuddleRecords(kept, await kept.rows.load());
    records.blocks = new IdBlocks(() => kept.ids.reserveBlock());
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

  /** Whether a write has not reached the data yet. */
  hasPendingWrites() {
    return this.pendingWrites > 0;
  }

  /** Writes out what waits and takes no more: the user's container is closing. */
  async close() {
    this.isClosed = true;
    await this.pending;
    await this.blocks?.close();
  }

  write(work: (kept: HuddleData) => Promise<unknown>) {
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
          await work(this.kept);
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
    await this.kept.rows.dropChat(threadId);
    await this.reload();
  }

  async reload() {
    await this.flush();
    this.rows = await this.kept.rows.load();
    this.resetCounters();
  }
}
