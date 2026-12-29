// One user's documents held in memory for the calls being answered, and the changes on their way to the rows. A store changes the copy
// at once; the answer to the call waits until the rows hold the change too.
import type { TextFiles } from '../../json-file';
import type { Cipher } from '../../settings';
import { filesOver, type UserDocuments } from './documents';
import type { Rows } from './document-rows';

export class DocumentCopy {
  private rows: Rows = new Map();
  private tail: Promise<unknown> = Promise.resolve();
  private queued = 0;
  private failure?: { at: number; error: unknown };

  /** The documents as stores read and write them. What is written is saved, and only the rows it changed. */
  readonly files: TextFiles;
  /** The same for a store whose changes are saved by saying again what was done: what it writes stays here. */
  readonly scratch: TextFiles;

  constructor(
    private readonly documents: UserDocuments,
    private readonly ownerId: string,
    cipher: Cipher
  ) {
    const current = (onWrite: Parameters<typeof filesOver>[2]): TextFiles => ({
      read: (file) => filesOver(this.rows, cipher).read(file),
      write: (file, text, mode) => filesOver(this.rows, cipher, onWrite).write(file, text, mode)
    });
    this.files = current((changes) => this.add(() => documents.write(ownerId, changes)));
    this.scratch = current(() => undefined);
  }

  /** Puts a change on its way, after those before it. */
  add(save: () => Promise<unknown>): void {
    const at = ++this.queued;
    this.tail = this.tail.then(save).catch((error: unknown) => {
      this.failure = { at, error };
    });
  }

  /** Names the changes made so far, for `saved`. */
  mark(): number {
    return this.queued;
  }

  /** Waits until every change on its way is saved. Rejects when one made after `since` could not be. */
  async saved(since: number): Promise<void> {
    await this.tail;
    if (this.failure && this.failure.at > since) {
      throw this.failure.error;
    }
  }

  /** Reads the rows again, after what is on its way has arrived: a copy never goes back behind a change made here. */
  async load(): Promise<void> {
    let queued: number;
    let rows: Rows;
    do {
      await this.tail;
      queued = this.queued;
      rows = await this.documents.rows(this.ownerId);
    } while (queued !== this.queued);

    this.rows = rows;
  }
}
