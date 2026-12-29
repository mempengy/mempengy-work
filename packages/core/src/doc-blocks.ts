// The blocks of a document as values: what is done to them is worked out here, and the data side keeps the result.
import { joinBlocks } from '@mempengy/shared/block-merge';
import type { BlockWrite } from '@mempengy/shared/block-write';
import { positionsBetween } from '@mempengy/shared/position-keys';
import { BlockDraft, BlockRefusal, newBlockId, type ApplyOptions, type StoredBlock } from './doc-block-draft';

export { BlockRefusal, newBlockId, type ApplyOptions, type StoredBlock };

/** The Markdown of a list of blocks, the way a document is read: blocks joined, and a newline at the end. */
export const renderBlocks = (blocks: Pick<StoredBlock, 'text' | 'tight'>[]): string => (blocks.length ? `${joinBlocks(blocks)}\n` : '');

/**
 * `pieces` as the blocks of a document, in order. A piece with an `id` keeps it (a version coming back); the rest get new IDs. Nothing
 * is matched with what was there: a block that is not named again is gone, so what hung on it (a lock, a comment's block) is too.
 */
export function blocksOfPieces(pieces: { id?: string; text: string; tight: boolean }[], revision: number): StoredBlock[] {
  const positions = positionsBetween(null, null, pieces.length);

  return pieces.map((piece, i) => ({ id: piece.id ?? newBlockId(), position: positions[i], text: piece.text, tight: piece.tight, changedIn: revision }));
}

/**
 * The blocks after the operations, applied in order as one change: if any is refused, none is applied. A block that is held by another
 * actor, or that changed after `baseRevision`, refuses an update, delete or move; a block other than those can change freely.
 */
export function applyBlockWrites(blocks: StoredBlock[], operations: BlockWrite[], options: ApplyOptions): StoredBlock[] {
  const draft = new BlockDraft(blocks, options);
  for (const operation of operations) {
    draft.run(operation);
  }

  return draft.result();
}
