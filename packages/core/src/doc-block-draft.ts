import { randomBytes } from 'node:crypto';
import type { Transaction } from 'kysely';
import type { AppDatabase } from './domains';
import type { BlockWrite } from '@mempengy/shared/block-write';
import { positionBetween } from '@mempengy/shared/position-keys';

export type DbTransaction = Transaction<AppDatabase>;

/** A block of a document as stored. */
export interface StoredBlock {
  id: string;
  position: string;
  text: string;
  tight: boolean;
  /** The artifact revision whose change last touched the block's text. */
  changedIn: number;
}

export interface ApplyOptions {
  /** The revision the writer read. An update, delete or move of a block that changed after it is refused. */
  baseRevision?: number;
  /** The revision this write becomes. */
  revision: number;
  /** Whether another actor holds the block, so this write must not touch it. */
  isHeld?: (id: string) => boolean;
  /** The user's write, which is never refused: a block that is gone is skipped, and one that is already there is updated. */
  isLenient?: boolean;
}

/** A block operation was refused: the block changed since the writer read it, is held, or is not there. */
export class BlockRefusal extends Error {
  constructor(
    readonly reason: 'stale' | 'held' | 'missing' | 'taken',
    readonly blockId: string,
    message: string
  ) {
    super(message);
  }
}

/** A block ID for a block made by the store. The editor makes its own the same way: random, so that two writers never pick one twice. */
export const newBlockId = (): string => randomBytes(9).toString('base64url');

const byPosition = (first: StoredBlock, second: StoredBlock) => (first.position < second.position ? -1 : 1);

/** A document's blocks while a list of operations is applied to them, one at a time, inside the transaction that stores them. */
export class BlockDraft {
  private readonly byId: Map<string, StoredBlock>;

  constructor(
    private readonly transaction: DbTransaction,
    private readonly artifactId: number,
    blocks: StoredBlock[],
    private readonly options: ApplyOptions
  ) {
    this.byId = new Map(blocks.map((block) => [block.id, block]));
  }

  /** The blocks as they stand, in order. */
  result(): StoredBlock[] {
    return [...this.byId.values()].sort(byPosition);
  }

  async run(operation: BlockWrite): Promise<void> {
    if (operation.kind === 'insert') {
      await this.insert(operation);
    } else if (operation.kind === 'update') {
      await this.update(operation);
    } else if (operation.kind === 'delete') {
      await this.remove(operation.id);
    } else {
      await this.move(operation.id, operation.after);
    }
  }

  /** The block, refused when it is held or changed since the writer read. A lenient write finds none of that. */
  private need(id: string): StoredBlock {
    const block = this.byId.get(id);
    if (!block) {
      throw new BlockRefusal('missing', id, `There is no block ${id}.`);
    }

    if (this.options.isHeld?.(id)) {
      throw new BlockRefusal('held', id, `Block ${id} is held by someone else.`);
    }

    const { baseRevision } = this.options;
    if (baseRevision !== undefined && block.changedIn > baseRevision && block.changedIn !== this.options.revision) {
      throw new BlockRefusal(
        'stale',
        id,
        `Block ${id} changed in revision ${block.changedIn}, after the revision ${baseRevision} you read. Call artifact_read and make your change again on the current text.`
      );
    }

    return block;
  }

  /** The position for a block that goes below `after`, before whatever is there now. */
  private placeAfter(after: string | null, skipping: string | null): string {
    const order = this.result().filter((block) => block.id !== skipping);
    let index = after === null ? -1 : order.findIndex((block) => block.id === after);
    if (after !== null && index < 0) {
      if (!this.options.isLenient) {
        throw new BlockRefusal('missing', after, `There is no block ${after} to go below.`);
      }

      index = order.length - 1; // the block it went below is gone: it goes last
    }

    return positionBetween(order[index]?.position ?? null, order[index + 1]?.position ?? null);
  }

  private async put(id: string, after: string | null, text: string, tight: boolean | undefined) {
    const row: StoredBlock = { id, position: this.placeAfter(after, null), text, tight: tight ?? false, changedIn: this.options.revision };
    await this.transaction
      .insertInto('doc_blocks')
      .values({
        id: row.id,
        artifact_id: this.artifactId,
        position: row.position,
        text: row.text,
        tight: row.tight ? 1 : 0,
        changed_in: row.changedIn
      })
      .execute();
    this.byId.set(id, row);
  }

  private async change(block: StoredBlock, text: string, tight: boolean | undefined) {
    const row: StoredBlock = { ...block, text, tight: tight ?? block.tight, changedIn: this.options.revision };
    await this.transaction
      .updateTable('doc_blocks')
      .set({ position: row.position, text: row.text, tight: row.tight ? 1 : 0, changed_in: row.changedIn })
      .where('id', '=', block.id)
      .execute();
    this.byId.set(block.id, row);
  }

  private async insert(operation: Extract<BlockWrite, { kind: 'insert' }>) {
    const id = operation.id ?? newBlockId();
    const found = this.byId.get(id);
    if (!this.options.isLenient && found) {
      throw new BlockRefusal('taken', id, `Block ${id} is already there.`);
    }

    if (!this.options.isLenient && operation.after !== null && !this.byId.has(operation.after)) {
      throw new BlockRefusal('missing', operation.after, `There is no block ${operation.after}.`);
    }

    if (found) {
      await this.change(found, operation.text, operation.tight);
    } else {
      await this.put(id, operation.after, operation.text, operation.tight);
    }
  }

  private async update(operation: Extract<BlockWrite, { kind: 'update' }>) {
    if (!this.byId.has(operation.id) && this.options.isLenient) {
      // The user typed in a block that was removed since: it comes back, last, as it has no place to go back to.
      await this.put(operation.id, this.result().at(-1)?.id ?? null, operation.text, operation.tight);

      return;
    }

    await this.change(this.need(operation.id), operation.text, operation.tight);
  }

  private async remove(id: string) {
    if (this.byId.has(id) || !this.options.isLenient) {
      this.need(id);
      await this.transaction.deleteFrom('doc_blocks').where('id', '=', id).execute();
      this.byId.delete(id);
    }
  }

  private async move(id: string, after: string | null) {
    if (!this.byId.has(id) && this.options.isLenient) {
      return;
    }

    const block = this.need(id);
    const row: StoredBlock = { ...block, position: this.placeAfter(after, block.id) };
    await this.transaction.updateTable('doc_blocks').set({ position: row.position }).where('id', '=', block.id).execute();
    this.byId.set(block.id, row);
  }
}
