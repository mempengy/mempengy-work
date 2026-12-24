/**
 * The editor's blocks and the store's, kept under the same IDs. The store keeps a document as a title block (when it has a title) and
 * the body's blocks; the editor holds the title apart and has only the body, plus empty lines that Markdown has no room for.
 */
import { splitBlocks } from '../../../../shared/block-merge';
import type { TextBlock } from '../../../../shared/block-write';
import { splitTitle } from '../../../../shared/doc-title';

/** A document's blocks as the store names them, split into the title block's ID and the body's. */
export interface StoreBlocks {
  blocks: TextBlock[];
  /** The ID of the block that holds the title line; null when the document has no title line. */
  titleId: string | null;
  /** The IDs of the blocks of the body, in order: the ones the editor's blocks are to carry. */
  bodyIds: string[];
}

/** How many blocks of `markdown` are its title line: 0 or 1. Null when the text does not split the way the store split it. */
function titleBlockCount(markdown: string): number | null {
  const count = splitBlocks(markdown).length - splitBlocks(splitTitle(markdown).body).length;

  return count === 0 || count === 1 ? count : null;
}

/** The store's blocks of a document, with their IDs; null when the IDs do not match the text, so the editor cannot adopt them. */
export function readStoreBlocks(markdown: string, blockIds: string[] | undefined): StoreBlocks | null {
  const split = splitBlocks(markdown);
  const titleBlocks = titleBlockCount(markdown);
  if (!blockIds || blockIds.length !== split.length || titleBlocks === null) {
    return null;
  }

  return {
    blocks: split.map((block, i) => ({ id: blockIds[i], text: block.text, tight: block.tight })),
    titleId: titleBlocks ? blockIds[0] : null,
    bodyIds: blockIds.slice(titleBlocks)
  };
}

/** What the editor and the store agree on once the editor's blocks carry the store's IDs; nothing when they could not be paired. */
export const pairedState = (store: StoreBlocks | null, editorIds: string[]) =>
  store && editorIds.join() === store.bodyIds.join() ? { blocks: store.blocks, titleId: store.titleId } : { blocks: null, titleId: null };

/**
 * The blocks the editor holds now: its text, split the way the store splits it, under the IDs of the editor's blocks. `editorIds` are
 * those of the blocks that have words, in order. Null when the text and the IDs do not pair up, and the editor then saves the whole text.
 */
export function readEditorBlocks(markdown: string, editorIds: string[], titleId: string | null, makeId: () => string): StoreBlocks | null {
  const split = splitBlocks(markdown);
  const titleBlocks = titleBlockCount(markdown);
  if (titleBlocks === null || split.length - titleBlocks !== editorIds.length) {
    return null;
  }

  const ownTitleId = titleBlocks ? (titleId ?? makeId()) : null;
  const ids = ownTitleId === null ? editorIds : [ownTitleId, ...editorIds];

  return { blocks: split.map((block, i) => ({ id: ids[i], text: block.text, tight: block.tight })), titleId: ownTitleId, bodyIds: editorIds };
}
