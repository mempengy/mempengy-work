import { and, asc, eq } from 'drizzle-orm';
import type { DatabaseSync } from 'node:sqlite';
import { docBlockVersions, docBlocks } from './schema';
import { orm } from './migrations';
import { joinBlocks } from '../shared/block-merge';
import type { BlockWrite } from '../shared/block-write';
import { positionsBetween } from '../shared/position-keys';
import { BlockDraft, BlockRefusal, newBlockId, type ApplyOptions, type StoredBlock, type Transaction } from './doc-block-draft';

export { BlockRefusal, newBlockId, type ApplyOptions, type StoredBlock };

/** The Markdown of a list of blocks, the way a document is read: blocks joined, and a newline at the end. */
export const renderBlocks = (blocks: Pick<StoredBlock, 'text' | 'tight'>[]): string => (blocks.length ? `${joinBlocks(blocks)}\n` : '');

/** The blocks of documents: what they hold, who changed them last, and the copies kept as versions. */
export class DocBlockStore {
  private orm: ReturnType<typeof orm>;

  constructor(private readonly db: DatabaseSync) {
    this.orm = orm(db);
  }

  /** Runs `work` as one change. Inside a transaction already open (a write that also stores the artifact), it is part of that one. */
  private atomic<Result>(work: (transaction: Transaction) => Result): Result {
    return this.db.isTransaction ? work(this.orm as unknown as Transaction) : (this.orm.transaction(work as (transaction: Transaction) => never) as Result);
  }

  /** The blocks in order. */
  list(artifactId: number): StoredBlock[] {
    return this.orm
      .select({ id: docBlocks.id, position: docBlocks.position, text: docBlocks.text, tight: docBlocks.tight, changedIn: docBlocks.changedIn })
      .from(docBlocks)
      .where(eq(docBlocks.artifactId, artifactId))
      .orderBy(asc(docBlocks.position))
      .all();
  }

  /** The document as Markdown. */
  render(artifactId: number): string {
    return renderBlocks(this.list(artifactId));
  }

  /**
   * Replaces every block with `pieces`, in order. A piece with an `id` keeps it (a version coming back); the rest get new IDs. Nothing is
   * matched with what was there: a block that is not named again is gone, so what hung on it (a lock, a comment's block) is too.
   */
  replaceWith(artifactId: number, pieces: { id?: string; text: string; tight: boolean }[], revision: number): StoredBlock[] {
    const positions = positionsBetween(null, null, pieces.length);
    const rows = pieces.map((piece, i) => ({
      id: piece.id ?? newBlockId(),
      position: positions[i],
      text: piece.text,
      tight: piece.tight,
      changedIn: revision
    }));

    return this.atomic((transaction) => {
      transaction.delete(docBlocks).where(eq(docBlocks.artifactId, artifactId)).run();
      if (rows.length) {
        transaction
          .insert(docBlocks)
          .values(rows.map((row) => ({ ...row, artifactId })))
          .run();
      }

      return rows;
    });
  }

  /**
   * Applies operations in order, as one change. If any is refused, none is applied. A block that is held by another actor, or that
   * changed after `baseRevision`, refuses an update, delete or move; a block other than those can change freely.
   */
  apply(artifactId: number, operations: BlockWrite[], options: ApplyOptions): StoredBlock[] {
    return this.atomic((transaction) => {
      const draft = new BlockDraft(transaction, artifactId, this.list(artifactId), options);
      operations.forEach((operation) => draft.run(operation));

      return draft.result();
    });
  }

  /** Keeps a copy of the block list as it stands, as the content of the version row `versionId`. */
  snapshot(artifactId: number, versionId: number): void {
    const blocks = this.list(artifactId);
    if (!blocks.length) {
      return;
    }

    this.orm
      .insert(docBlockVersions)
      .values(blocks.map((block, position) => ({ versionId, blockId: block.id, position, text: block.text, tight: block.tight })))
      .run();
  }

  /** The blocks a version held, in order. */
  versionBlocks(versionId: number): Pick<StoredBlock, 'id' | 'text' | 'tight'>[] {
    return this.orm
      .select({ id: docBlockVersions.blockId, text: docBlockVersions.text, tight: docBlockVersions.tight })
      .from(docBlockVersions)
      .where(eq(docBlockVersions.versionId, versionId))
      .orderBy(asc(docBlockVersions.position))
      .all();
  }

  /** Brings a version's blocks back with the IDs they had. Blocks made since are removed. */
  restore(artifactId: number, versionId: number, revision: number): StoredBlock[] {
    return this.replaceWith(artifactId, this.versionBlocks(versionId), revision);
  }

  /** Takes away every block of a document, for an artifact that is not a document (any more). */
  clear(artifactId: number): void {
    this.orm.delete(docBlocks).where(eq(docBlocks.artifactId, artifactId)).run();
  }

  /** The block with this ID, if it is in the document. */
  find(artifactId: number, id: string): StoredBlock | undefined {
    return this.orm
      .select({ id: docBlocks.id, position: docBlocks.position, text: docBlocks.text, tight: docBlocks.tight, changedIn: docBlocks.changedIn })
      .from(docBlocks)
      .where(and(eq(docBlocks.artifactId, artifactId), eq(docBlocks.id, id)))
      .get();
  }
}
