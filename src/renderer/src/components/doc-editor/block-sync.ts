/**
 * The editor's blocks and the store's, kept under the same IDs. The store keeps a document as a title block (when it has a title) and
 * the body's blocks; the editor holds the title apart and has only the body, plus empty lines that Markdown has no room for.
 */
import { splitBlocks } from '../../../../shared/block-merge';
import type { TextBlock } from '../../../../shared/block-write';
import { splitTitle } from '../../../../shared/doc-title';
import { headingOf } from '../../../../shared/block-ids';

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

/** A document's blocks as the store holds them: the first is the title when it is a level one heading, the rest are the body's. */
export function readStoreBlocks(blocks: TextBlock[]): StoreBlocks {
  const hasTitle = blocks.length > 0 && headingOf(blocks[0].text)?.level === 1;

  return { blocks, titleId: hasTitle ? blocks[0].id : null, bodyIds: blocks.slice(hasTitle ? 1 : 0).map((block) => block.id) };
}

/** What the editor and the store agree on once the editor's blocks carry the store's IDs; nothing when they could not be paired. */
export const pairedState = (store: StoreBlocks, editorIds: string[]) =>
  editorIds.join() === store.bodyIds.join() ? { blocks: store.blocks, titleId: store.titleId } : { blocks: null, titleId: null };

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
