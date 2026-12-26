import type { Transaction } from 'kysely';
import type { FeatureDb } from '../../../src/feature-api/main';
import { dropChatData, exportHuddleData, type Exported } from './data';
import type { HuddleDatabase } from './db-types';

type Write = (tx: Transaction<HuddleDatabase>) => Promise<unknown>;

/** Synchronous run hooks read the hydrated records. A single writer commits each operation in order. */
export class HuddleRecords {
  private pending: Promise<void> = Promise.resolve();
  private failure: unknown;
  private readonly counters = { messages: 0, questions: 0, inbox: 0 };

  constructor(
    readonly db: FeatureDb<HuddleDatabase>,
    public rows: Exported
  ) {
    this.resetCounters();
  }

  static async open(db: FeatureDb<HuddleDatabase>) {
    return new HuddleRecords(db, await exportHuddleData(db));
  }

  private resetCounters() {
    for (const table of ['messages', 'questions', 'inbox'] as const) {
      this.counters[table] = this.rows[table].at(-1)?.id ?? 0;
    }
  }

  nextId(table: keyof typeof this.counters) {
    return ++this.counters[table];
  }

  write(work: Write) {
    if (this.failure) {
      throw this.failure;
    }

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
