import { extentOf, headingOf, type Identified } from '../../../shared/block-ids';
import { splitBlocks } from '../../../shared/block-merge';
import { normalizeHeading, PENDING } from '../../../shared/outline';
import type { BlockWrite } from '../../../shared/block-write';
import { newBlockId } from '../../doc-blocks';

const isPending = (text: string) => new RegExp(`^${PENDING.source}$`).test(text.trim());

/**
 * The writes that fill one pending section: its marker block takes the first piece of the body and the rest go below it. Only the
 * marker (or nothing) is replaced, so what the user wrote anywhere else is not touched. Throws a message the model can act on.
 */
export function fillSectionWrites(blocks: Identified[], heading: string, body: string): BlockWrite[] {
  const want = normalizeHeading(heading);
  const head = blocks.find((block) => normalizeHeading(headingOf(block.text)?.title ?? '\u0000') === want);
  if (!head) {
    const titles = blocks.flatMap((block) => headingOf(block.text)?.title ?? []).map((title) => `"${title}"`);
    throw new Error(`There is no heading "${heading}". Headings: ${titles.join(', ') || '(none)'}.`);
  }

  const inside = extentOf(blocks, head.id).slice(1);
  if (inside.length && !(inside.length === 1 && isPending(inside[0].text))) {
    throw new Error(`Section "${heading}" already has content (the user may have written it). Use artifact_edit to change it.`);
  }

  // A heading line repeating the section's own is dropped.
  const pieces = splitBlocks(body.trim()).filter((piece, i) => !(i === 0 && normalizeHeading(headingOf(piece.text)?.title ?? '\u0000') === want));
  if (!pieces.length) {
    throw new Error(`There is no text to write under "${heading}".`);
  }

  const writes: BlockWrite[] = [];
  let above = head.id;
  pieces.forEach((piece, i) => {
    if (i === 0 && inside.length) {
      writes.push({ kind: 'update', id: inside[0].id, text: piece.text, tight: piece.tight });
      above = inside[0].id;

      return;
    }

    const id = newBlockId();
    writes.push({ kind: 'insert', id, after: above, text: piece.text, tight: piece.tight });
    above = id;
  });

  return writes;
}
