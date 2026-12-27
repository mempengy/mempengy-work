import type { AppDb } from './domains';
import { joinBlocks } from '@mempengy/shared/block-merge';
import type { BlockWrite } from '@mempengy/shared/block-write';
import { positionsBetween } from '@mempengy/shared/position-keys';
import { BlockDraft, BlockRefusal, newBlockId, type ApplyOptions, type DbTransaction, type StoredBlock } from './doc-block-draft';

export { BlockRefusal, newBlockId, type ApplyOptions, type DbTransaction, type StoredBlock };

/** The Markdown of a list of blocks, the way a document is read: blocks joined, and a newline at the end. */
export const renderBlocks = (blocks: Pick<StoredBlock, 'text' | 'tight'>[]): string => (blocks.length ? `${joinBlocks(blocks)}\n` : '');

const toStoredBlock = (row: { id: string; position: string; text: string; tight: number; changed_in: number }): StoredBlock => ({
  id: row.id,
  position: row.position,
  text: row.text,
  tight: Boolean(row.tight),
  changedIn: row.changed_in
});

/** The blocks of documents: what they hold, who changed them last, and the copies kept as versions. */
export class DocBlockStore {
  constructor(private readonly db: AppDb) {}

  /** The blocks in order. */
  async list(artifactId: number, executor: AppDb | DbTransaction = this.db): Promise<StoredBlock[]> {
    const rows = await executor
      .selectFrom('doc_blocks')
      .select(['id', 'position', 'text', 'tight', 'changed_in'])
      .where('artifact_id', '=', artifactId)
      .orderBy('position', 'asc')
      .execute();

    return rows.map(toStoredBlock);
  }

  /** The document as Markdown. */
  async render(artifactId: number): Promise<string> {
    return renderBlocks(await this.list(artifactId));
  }

  /**
   * Replaces every block with `pieces`, in order. A piece with an `id` keeps it (a version coming back); the rest get new IDs. Nothing is
   * matched with what was there: a block that is not named again is gone, so what hung on it (a lock, a comment's block) is too.
   */
  async replaceWith(
    artifactId: number,
    pieces: { id?: string; text: string; tight: boolean }[],
    revision: number,
    executor?: DbTransaction
  ): Promise<StoredBlock[]> {
    const positions = positionsBetween(null, null, pieces.length);
    const rows: StoredBlock[] = pieces.map((piece, i) => ({
      id: piece.id ?? newBlockId(),
      position: positions[i],
      text: piece.text,
      tight: piece.tight,
      changedIn: revision
    }));

    const work = async (tx: DbTransaction) => {
      await tx.deleteFrom('doc_blocks').where('artifact_id', '=', artifactId).execute();
      if (rows.length) {
        await tx
          .insertInto('doc_blocks')
          .values(
            rows.map((row) => ({
              id: row.id,
              artifact_id: artifactId,
              position: row.position,
              text: row.text,
              tight: row.tight ? 1 : 0,
              changed_in: row.changedIn
            }))
          )
          .execute();
      }

      return rows;
    };

    return executor ? work(executor) : this.db.transaction().execute(work);
  }

  /**
   * Applies operations in order, as one change. If any is refused, none is applied. A block that is held by another actor, or that
   * changed after `baseRevision`, refuses an update, delete or move; a block other than those can change freely.
   */
  async apply(artifactId: number, operations: BlockWrite[], options: ApplyOptions, executor?: DbTransaction): Promise<StoredBlock[]> {
    const work = async (tx: DbTransaction) => {
      const draft = new BlockDraft(tx, artifactId, await this.list(artifactId, tx), options);
      for (const operation of operations) {
        await draft.run(operation);
      }

      return draft.result();
    };

    return executor ? work(executor) : this.db.transaction().execute(work);
  }

  /** Keeps a copy of the block list as it stands, as the content of the version row `versionId`. */
  async snapshot(artifactId: number, versionId: number, executor: AppDb | DbTransaction = this.db): Promise<void> {
    const blocks = await this.list(artifactId, executor);
    if (!blocks.length) {
      return;
    }

    await executor
      .insertInto('doc_block_versions')
      .values(
        blocks.map((block, position) => ({
          version_id: versionId,
          block_id: block.id,
          position,
          text: block.text,
          tight: block.tight ? 1 : 0
        }))
      )
      .execute();
  }

  /** The blocks a version held, in order. */
  async versionBlocks(versionId: number): Promise<Pick<StoredBlock, 'id' | 'text' | 'tight'>[]> {
    const rows = await this.db
      .selectFrom('doc_block_versions')
      .select(['block_id', 'text', 'tight'])
      .where('version_id', '=', versionId)
      .orderBy('position', 'asc')
      .execute();

    return rows.map((row) => ({ id: row.block_id, text: row.text, tight: Boolean(row.tight) }));
  }

  /** Brings a version's blocks back with the IDs they had. Blocks made since are removed. */
  async restore(artifactId: number, versionId: number, revision: number): Promise<StoredBlock[]> {
    return this.replaceWith(artifactId, await this.versionBlocks(versionId), revision);
  }

  /** Takes away every block of a document, for an artifact that is not a document (any more). */
  async clear(artifactId: number): Promise<void> {
    await this.db.deleteFrom('doc_blocks').where('artifact_id', '=', artifactId).execute();
  }

  /** The block with this ID, if it is in the document. */
  async find(artifactId: number, id: string): Promise<StoredBlock | undefined> {
    const row = await this.db
      .selectFrom('doc_blocks')
      .select(['id', 'position', 'text', 'tight', 'changed_in'])
      .where('artifact_id', '=', artifactId)
      .where('id', '=', id)
      .executeTakeFirst();

    return row ? toStoredBlock(row) : undefined;
  }
}
