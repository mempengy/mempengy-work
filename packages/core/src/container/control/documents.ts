// A user's small files (settings, keys, connectors) as rows: the one place that holds them. A change is made on what the rows hold
// while they are locked, so servers never write over each other and there is nothing to merge.
import { basename } from 'node:path';
import type { AppDb } from '../../domains';
import type { TextFiles } from '../../json-file';
import { runAsOwner } from '../../ownership';
import { joined } from './database';

/** Stands for the folder that file-based stores are given: only the file's name says which document is meant. */
export const DOCUMENTS_DIR = '/documents';

/** The row that a change holds, so that the first change of a user waits its turn as every other one does. */
const LOCK = '';

function filesOver(documents: Map<string, string>, written?: Set<string>): TextFiles {
  return {
    read: (file) => documents.get(basename(file)),
    write: (file, text) => {
      if (!written) {
        throw new Error('These documents were opened to be read.');
      }

      documents.set(basename(file), text);
      written.add(basename(file));
    }
  };
}

export class UserDocuments {
  constructor(
    private readonly db: AppDb,
    /** Told after a change is committed which documents changed. */
    private readonly onChanged: (ownerId: string, names: string[]) => void = () => undefined
  ) {}

  /** Every document by name, as it is now. */
  async all(ownerId: string): Promise<Map<string, string>> {
    return runAsOwner(ownerId, () => this.load());
  }

  /** The documents as they are now, to be read. */
  async read(ownerId: string): Promise<TextFiles> {
    return filesOver(await runAsOwner(ownerId, () => this.load()));
  }

  /**
   * Runs `work` on the user's documents and saves what it wrote, one change at a time on all servers. The documents are locked while it
   * runs, so it must not wait for anything outside this database: ask the network first.
   */
  async update<Result>(ownerId: string, work: (files: TextFiles) => Result | Promise<Result>): Promise<Result> {
    const written = new Set<string>();
    const result = await runAsOwner(ownerId, async () => {
      // Outside the transaction, so that two first changes meet here and then queue on the row.
      await this.db
        .insertInto('user_documents')
        .values({ owner_id: ownerId, name: LOCK, content: '', updated_at: Date.now() })
        .onConflict((conflict) => conflict.columns(['owner_id', 'name']).doNothing())
        .execute();

      return joined(this.db, async () => {
        await this.db.updateTable('user_documents').set({ updated_at: Date.now() }).where('name', '=', LOCK).execute();
        const documents = await this.load();
        const value = await work(filesOver(documents, written));
        for (const name of written) {
          const row = { content: documents.get(name)!, updated_at: Date.now() };
          await this.db
            .insertInto('user_documents')
            .values({ owner_id: ownerId, name, ...row })
            .onConflict((conflict) => conflict.columns(['owner_id', 'name']).doUpdateSet(row))
            .execute();
        }

        return value;
      });
    });
    if (written.size) {
      this.onChanged(ownerId, [...written]);
    }

    return result;
  }

  private async load(): Promise<Map<string, string>> {
    const rows = await this.db.selectFrom('user_documents').select(['name', 'content']).where('name', '!=', LOCK).execute();

    return new Map(rows.map((row) => [row.name, row.content]));
  }
}
