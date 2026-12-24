import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { docBlocks } from './schema';
import type { orm } from './migrations';
import type { BlockWrite } from '../shared/block-write';
import { positionBetween } from '../shared/position-keys';

export type Transaction = Parameters<Parameters<ReturnType<typeof orm>['transaction']>[0]>[0];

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
    private readonly transaction: Transaction,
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

  run(operation: BlockWrite): void {
    if (operation.kind === 'insert') {
      this.insert(operation);
    } else if (operation.kind === 'update') {
      this.update(operation);
    } else if (operation.kind === 'delete') {
      this.remove(operation.id);
    } else {
      this.move(operation.id, operation.after);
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

  private put(id: string, after: string | null, text: string, tight: boolean | undefined) {
    const row = { id, position: this.placeAfter(after, null), text, tight: tight ?? false, changedIn: this.options.revision };
    this.transaction
      .insert(docBlocks)
      .values({ ...row, artifactId: this.artifactId })
      .run();
    this.byId.set(id, row);
  }

  private change(block: StoredBlock, text: string, tight: boolean | undefined) {
    const row = { ...block, text, tight: tight ?? block.tight, changedIn: this.options.revision };
    this.transaction.update(docBlocks).set(row).where(eq(docBlocks.id, block.id)).run();
    this.byId.set(block.id, row);
  }

  private insert(operation: Extract<BlockWrite, { kind: 'insert' }>) {
    const id = operation.id ?? newBlockId();
    const found = this.byId.get(id);
    if (!this.options.isLenient && found) {
      throw new BlockRefusal('taken', id, `Block ${id} is already there.`);
    }

    if (!this.options.isLenient && operation.after !== null && !this.byId.has(operation.after)) {
      throw new BlockRefusal('missing', operation.after, `There is no block ${operation.after}.`);
    }

    if (found) {
      this.change(found, operation.text, operation.tight);
    } else {
      this.put(id, operation.after, operation.text, operation.tight);
    }
  }

  private update(operation: Extract<BlockWrite, { kind: 'update' }>) {
    if (!this.byId.has(operation.id) && this.options.isLenient) {
      // The user typed in a block that was removed since: it comes back, last, as it has no place to go back to.
      this.put(operation.id, this.result().at(-1)?.id ?? null, operation.text, operation.tight);

      return;
    }

    this.change(this.need(operation.id), operation.text, operation.tight);
  }

  private remove(id: string) {
    if (this.byId.has(id) || !this.options.isLenient) {
      this.need(id);
      this.transaction.delete(docBlocks).where(eq(docBlocks.id, id)).run();
      this.byId.delete(id);
    }
  }

  private move(id: string, after: string | null) {
    if (!this.byId.has(id) && this.options.isLenient) {
      return;
    }

    const block = this.need(id);
    const row = { ...block, position: this.placeAfter(after, block.id) };
    this.transaction.update(docBlocks).set({ position: row.position }).where(eq(docBlocks.id, block.id)).run();
    this.byId.set(block.id, row);
  }
}
