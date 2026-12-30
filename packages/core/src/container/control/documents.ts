// A user's small files (settings, keys, connectors) as rows: the one place that holds them. A change is made on what the rows hold
// while they are locked, so servers never write over each other and there is nothing to merge.
import { basename } from 'node:path';
import type { AppDb } from '../../domains';
import type { TextFiles } from '../../json-file';
import { runAsOwner } from '../../ownership';
import type { Cipher } from '../../settings';
import { joined } from './database';
import { applyChanges, changesOf, isSealedRow, readDocument, type Rows } from './document-rows';

/** Stands for the folder that file-based stores are given: only the file's name says which document is meant. */
export const DOCUMENTS_DIR = '/documents';

/** The row that a change holds, so that the first change of a user waits its turn as every other one does. */
const LOCK = '';

export type RowChanges = ReadonlyMap<string, string | null>;

/** The rows as the files that stores read and write. A write changes `rows` at once; `onWrite` is told what it changed. */
export function filesOver(rows: Rows, cipher: Cipher, onWrite?: (changes: RowChanges) => void): TextFiles {
  return {
    read: (file) => readDocument(rows, basename(file), cipher),
    write: (file, text) => {
      if (!onWrite) {
        throw new Error('These documents were opened to be read.');
      }

      const changes = changesOf(rows, basename(file), text, cipher);
      applyChanges(rows, changes);
      if (changes.size) {
        onWrite(changes);
      }
    }
  };
}

export class UserDocuments {
  constructor(
    private readonly db: AppDb,
    private readonly cipher: Cipher,
    /** Told after a change is committed which rows changed. */
    private readonly onChanged: (ownerId: string, names: string[]) => void = () => undefined
  ) {}

  /** Every row, as it is now. */
  async rows(ownerId: string): Promise<Rows> {
    return runAsOwner(ownerId, () => this.load());
  }

  /** Reads one field row (`<document>/<field>`) directly without loading the user's other documents. */
  async getField<Value>(ownerId: string, document: string, field: string): Promise<Value | undefined> {
    const key = `${document}/${field}`;
    const row = await runAsOwner(ownerId, () => this.db.selectFrom('user_documents').select('content').where('name', '=', key).executeTakeFirst());
    if (!row) {
      return undefined;
    }

    const raw = isSealedRow(key) ? this.cipher.decrypt(row.content) : row.content;

    return JSON.parse(raw) as Value;
  }

  /** Writes one field row (`<document>/<field>`) under the user's lock, ensuring the parent document marker exists. */
  async putField(ownerId: string, document: string, field: string, value: unknown): Promise<void> {
    const key = `${document}/${field}`;
    const changes = new Map<string, string | null>([
      [document, '{}'],
      [key, JSON.stringify(value)]
    ]);
    await this.write(ownerId, changes);
  }

  /** Deletes one field row (`<document>/<field>`) under the user's lock. */
  async deleteField(ownerId: string, document: string, field: string): Promise<void> {
    await this.write(ownerId, new Map([[`${document}/${field}`, null]]));
  }

  /** Atomically reads and optionally replaces or deletes one field row (`<document>/<field>`) under the user's lock. */
  async updateField<Value, Result>(
    ownerId: string,
    document: string,
    field: string,
    work: (current: Value | undefined) => { next?: Value | null; result: Result } | Promise<{ next?: Value | null; result: Result }>
  ): Promise<Result> {
    const key = `${document}/${field}`;

    return this.inTransaction(ownerId, async (rows, record) => {
      const existing = rows.get(key);
      const current = existing === undefined ? undefined : (JSON.parse(existing) as Value);
      const { next, result } = await work(current);
      if (next === null) {
        record(new Map([[key, null]]));
      } else if (next !== undefined) {
        record(
          new Map([
            [document, '{}'],
            [key, JSON.stringify(next)]
          ])
        );
      }

      return result;
    });
  }

  /** Runs `work` directly on the user's locked row map without virtual-file serialization. */
  async updateRows<Result>(ownerId: string, work: (rows: Rows, record: (changes: RowChanges) => void) => Result | Promise<Result>): Promise<Result> {
    return this.inTransaction(ownerId, work);
  }

  /** The documents as they are now, to be read. */
  async read(ownerId: string): Promise<TextFiles> {
    return filesOver(await this.rows(ownerId), this.cipher);
  }

  /**
   * Runs `work` on the user's documents and saves what it changed, one change at a time on all servers. The documents are locked while
   * it runs, so it must not wait for anything outside this database: ask the network first.
   */
  async update<Result>(ownerId: string, work: (files: TextFiles) => Result | Promise<Result>): Promise<Result> {
    return this.inTransaction(ownerId, (rows, record) => work(filesOver(rows, this.cipher, record)));
  }

  /** Makes changes that were worked out on a copy: only the rows they name are touched. */
  async write(ownerId: string, changes: RowChanges): Promise<void> {
    await this.inTransaction(ownerId, (_rows, record) => record(changes));
  }

  private async inTransaction<Result>(ownerId: string, work: (rows: Rows, record: (changes: RowChanges) => void) => Result | Promise<Result>): Promise<Result> {
    const changed = new Map<string, string | null>();
    const result = await runAsOwner(ownerId, async () => {
      // Outside the transaction, so that two first changes meet here and then queue on the row.
      await this.db
        .insertInto('user_documents')
        .values({ owner_id: ownerId, name: LOCK, content: '', updated_at: Date.now() })
        .onConflict((conflict) => conflict.columns(['owner_id', 'name']).doNothing())
        .execute();

      return joined(this.db, async () => {
        await this.db.updateTable('user_documents').set({ updated_at: Date.now() }).where('name', '=', LOCK).execute();
        const value = await work(await this.load(), (changes) => changes.forEach((content, row) => changed.set(row, content)));
        await this.save(ownerId, changed);

        return value;
      });
    });
    if (changed.size) {
      this.onChanged(ownerId, [...changed.keys()]);
    }

    return result;
  }

  private async save(ownerId: string, changes: RowChanges): Promise<void> {
    for (const [name, content] of changes) {
      if (content === null) {
        await this.db.deleteFrom('user_documents').where('name', '=', name).execute();
        continue;
      }

      const row = { content: isSealedRow(name) ? this.cipher.encrypt(content) : content, updated_at: Date.now() };
      await this.db
        .insertInto('user_documents')
        .values({ owner_id: ownerId, name, ...row })
        .onConflict((conflict) => conflict.columns(['owner_id', 'name']).doUpdateSet(row))
        .execute();
    }
  }

  private async load(): Promise<Rows> {
    const rows = await this.db.selectFrom('user_documents').select(['name', 'content']).where('name', '!=', LOCK).execute();

    return new Map(rows.map((row) => [row.name, isSealedRow(row.name) ? this.cipher.decrypt(row.content) : row.content]));
  }
}
