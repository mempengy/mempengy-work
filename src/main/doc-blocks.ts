import { and, asc, eq } from 'drizzle-orm';
import type { DatabaseSync } from 'node:sqlite';
import { docBlockVersions, docBlocks } from './schema';
import { orm } from './migrations';
import { matchBlocks } from '../shared/block-ids';
import { joinBlocks, splitBlocks } from '../shared/block-merge';
import type { BlockWrite } from '../shared/block-write';
import { positionBetween, positionsBetween } from '../shared/position-keys';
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
  /** The blocks `markdown` would have if it were written whole, with the IDs `replaceAll` would give, but nothing stored. A new block is `new:<n>`. */
  preview(artifactId: number, markdown: string): { id: string; text: string }[] {
    const old = this.list(artifactId);
    const texts = splitBlocks(markdown).map((block) => block.text);
    const kept = matchBlocks(old, texts);

    return texts.map((text, i) => ({ id: kept[i] ?? `new:${i}`, text }));
  }

  render(artifactId: number): string {
    return renderBlocks(this.list(artifactId));
  }

  /**
   * Replaces the whole document with `markdown`. Blocks that go on keep their IDs (the guess `matchBlocks` makes); the rest get new
   * ones. Only blocks whose text changed, or that are new, are marked as changed in `revision`.
   */
  replaceAll(artifactId: number, markdown: string, revision: number): StoredBlock[] {
    const old = this.list(artifactId);
    const incoming = splitBlocks(markdown);
    const kept = matchBlocks(
      old.map((block, i) => ({ id: i, text: block.text })),
      incoming.map((block) => block.text)
    );

    return this.atomic((transaction) => {
      const next: StoredBlock[] = [];
      const gone = new Set(old.map((block) => block.id));
      let previous: string | null = null;
      incoming.forEach((block, i) => {
        const before = kept[i] === null ? undefined : old[kept[i]!];
        // A block keeps its place while the places of the blocks kept so far still rise.
        let position = before && (previous === null || before.position > previous) ? before.position : null;
        if (position === null) {
          const upper = kept
            .slice(i + 1)
            .map((index) => (index === null ? undefined : old[index]?.position))
            .find((candidate) => candidate !== undefined && (previous === null || candidate > previous));
          position = positionBetween(previous, upper ?? null);
        }

        const id = before?.id ?? newBlockId();
        gone.delete(id);
        const changedIn = before && before.text === block.text ? before.changedIn : revision;
        const row = { id, position, text: block.text, tight: block.tight, changedIn };
        if (!before) {
          transaction
            .insert(docBlocks)
            .values({ ...row, artifactId })
            .run();
        } else if (before.position !== position || before.text !== block.text || before.tight !== block.tight) {
          transaction.update(docBlocks).set(row).where(eq(docBlocks.id, id)).run();
        }

        next.push(row);
        previous = position;
      });
      for (const id of gone) {
        transaction.delete(docBlocks).where(eq(docBlocks.id, id)).run();
      }

      return next;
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
    const saved = this.versionBlocks(versionId);
    const positions = positionsBetween(null, null, saved.length);

    return this.atomic((transaction) => {
      transaction.delete(docBlocks).where(eq(docBlocks.artifactId, artifactId)).run();
      const restored = saved.map((block, i) => ({ id: block.id, position: positions[i], text: block.text, tight: block.tight, changedIn: revision }));
      if (restored.length) {
        transaction
          .insert(docBlocks)
          .values(restored.map((row) => ({ ...row, artifactId })))
          .run();
      }

      return restored;
    });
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
