// The blocks of documents, in the database: what they hold, who changed them last, and the copies kept as versions.
import type { Transaction } from 'kysely';
import type { BlockWrite } from '@mempengy/shared/block-write';
import type { AppDatabase, AppDb } from '../../domains';
import { applyBlockWrites, blocksOfPieces, renderBlocks, type ApplyOptions, type StoredBlock } from '../../doc-blocks';

export type DbTransaction = Transaction<AppDatabase>;

const toStoredBlock = (row: { id: string; position: string; text: string; tight: number; changed_in: number }): StoredBlock => ({
  id: row.id,
  position: row.position,
  text: row.text,
  tight: Boolean(row.tight),
  changedIn: row.changed_in
});

const toRow = (artifactId: number, block: StoredBlock) => ({
  id: block.id,
  artifact_id: artifactId,
  position: block.position,
  text: block.text,
  tight: block.tight ? 1 : 0,
  changed_in: block.changedIn
});

const isSame = (first: StoredBlock, second: StoredBlock) =>
  first.position === second.position && first.text === second.text && first.tight === second.tight && first.changedIn === second.changedIn;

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

  /** Makes the stored blocks these, writing only what differs. */
  async store(artifactId: number, blocks: StoredBlock[], tx: DbTransaction): Promise<void> {
    const stored = await this.list(artifactId, tx);
    const before = new Map(stored.map((block) => [block.id, block]));
    const kept = new Set(blocks.map((block) => block.id));
    const gone = [...before.keys()].filter((id) => !kept.has(id));
    for (let i = 0; i < gone.length; i += 500) {
      await tx
        .deleteFrom('doc_blocks')
        .where('id', 'in', gone.slice(i, i + 500))
        .execute();
    }

    const added = blocks.filter((block) => !before.has(block.id));
    for (let i = 0; i < added.length; i += 100) {
      await tx
        .insertInto('doc_blocks')
        .values(added.slice(i, i + 100).map((block) => toRow(artifactId, block)))
        .execute();
    }

    for (const block of blocks) {
      const old = before.get(block.id);
      if (old && !isSame(old, block)) {
        const { id, ...values } = toRow(artifactId, block);
        await tx.updateTable('doc_blocks').set(values).where('id', '=', id).execute();
      }
    }
  }

  /** Replaces every block with `pieces` (see `blocksOfPieces`). */
  async replaceWith(artifactId: number, pieces: { id?: string; text: string; tight: boolean }[], revision: number): Promise<StoredBlock[]> {
    const rows = blocksOfPieces(pieces, revision);
    await this.db.transaction().execute(async (tx) => {
      await tx.deleteFrom('doc_blocks').where('artifact_id', '=', artifactId).execute();
      await this.store(artifactId, rows, tx);
    });

    return rows;
  }

  /** Applies operations in order, as one change (see `applyBlockWrites`). */
  apply(artifactId: number, operations: BlockWrite[], options: ApplyOptions): Promise<StoredBlock[]> {
    return this.db.transaction().execute(async (tx) => {
      const blocks = applyBlockWrites(await this.list(artifactId, tx), operations, options);
      await this.store(artifactId, blocks, tx);

      return blocks;
    });
  }

  /** Keeps a copy of the block list as it stands, as the content of the version row `versionId`. */
  async snapshot(artifactId: number, versionId: number, executor: AppDb | DbTransaction = this.db): Promise<void> {
    const blocks = await this.list(artifactId, executor);
    for (let i = 0; i < blocks.length; i += 100) {
      await executor
        .insertInto('doc_block_versions')
        .values(
          blocks.slice(i, i + 100).map((block, offset) => ({
            version_id: versionId,
            block_id: block.id,
            position: i + offset,
            text: block.text,
            tight: block.tight ? 1 : 0
          }))
        )
        .execute();
    }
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
