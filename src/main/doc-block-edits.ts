import { joinBlocks, splitBlocks } from '../shared/block-merge';
import { diffById, type BlockWrite, type TextBlock } from '../shared/block-write';
import { applyTextEdits, type TextEdit } from './artifact-text-edits';
import { newBlockId } from './doc-blocks';

/** A block with the text it takes in the document, and the text after it up to the next block. */
interface Extent {
  start: number;
  /** Where the block's own text ends. */
  end: number;
  /** Where the next block starts. */
  next: number;
}

const render = (blocks: TextBlock[]) => (blocks.length ? `${joinBlocks(blocks)}\n` : '');

/** Where each block lies in the document as it is read. */
function extentsOf(blocks: TextBlock[]): Extent[] {
  let at = 0;

  return blocks.map((block, i) => {
    const end = at + block.text.length;
    const gap = block.tight ? 1 : 2;
    const next = end + (i < blocks.length - 1 ? gap : 1);
    const extent = { start: at, end, next };
    at = next;

    return extent;
  });
}

/**
 * The ID each new piece of an edited run takes. A piece whose words are the same as a block of the run keeps that block's ID, so the
 * block an edit only moved past stays the same block. Between two such pieces, the ones left over take the old blocks left over, in
 * order; a piece with no block left is new.
 */
function pairRun(run: TextBlock[], pieces: { text: string }[]): string[] {
  const ids: (string | undefined)[] = pieces.map(() => undefined);
  const taken = new Set<string>();
  pieces.forEach((piece, i) => {
    const same = run.find((old) => !taken.has(old.id ?? '') && old.text === piece.text);
    if (same) {
      ids[i] = same.id;
      taken.add(same.id ?? '');
    }
  });
  let at = 0;
  pieces.forEach((_, i) => {
    if (ids[i]) {
      at = run.findIndex((old) => old.id === ids[i]) + 1;

      return;
    }

    while (at < run.length && taken.has(run[at].id ?? '')) {
      at++;
    }

    if (at < run.length) {
      ids[i] = run[at].id;
      taken.add(run[at].id ?? '');
      at++;
    }
  });

  return ids.map((id) => id ?? newBlockId());
}

/**
 * One edit applied to the blocks it falls in, and only to them. Words inside one block change that block, which keeps its ID (and
 * a new block follows it for each blank line the new words add). Words across blocks replace that run of blocks: the first new block
 * keeps the first old block's ID, the rest are new.
 */
function editBlocks(blocks: TextBlock[], edit: TextEdit): TextBlock[] {
  const text = render(blocks);
  applyTextEdits(text, [edit]); // refuses words that are not there exactly once, with a message the model can act on
  const from = text.indexOf(edit.oldText);
  const to = from + edit.oldText.length;
  const extents = extentsOf(blocks);
  let first = extents.findIndex((extent) => extent.next > from);
  let last = extents.findIndex((extent) => extent.next >= to);
  if (last < 0) {
    last = blocks.length - 1;
  }

  // Words that end in the gap after a block take the block after it in.
  while (last >= 0 && last < blocks.length - 1 && to > extents[last].end) {
    last++;
  }

  first = Math.max(first, 0);
  const run = blocks.slice(first, last + 1);
  const runStart = extents[first].start;
  const runText = text.slice(runStart, extents[last].end);
  const edited = runText.slice(0, from - runStart) + edit.newText + runText.slice(Math.min(to, extents[last].end) - runStart);
  const pieces = splitBlocks(edited.trim() ? edited : '').map((piece) => ({ ...piece }));
  if (pieces.length) {
    pieces[pieces.length - 1].tight = run[run.length - 1].tight;
  }

  const ids = pairRun(run, pieces);
  const made: TextBlock[] = pieces.map((piece, i) => ({ id: ids[i], text: piece.text, tight: piece.tight }));

  return [...blocks.slice(0, first), ...made, ...blocks.slice(last + 1)];
}

/** The block writes that apply `edits` to the document, in order, each to the result of the one before. Throws, naming the edit that failed. */
export function editsAsWrites(blocks: TextBlock[], edits: TextEdit[]): BlockWrite[] {
  const edited = edits.reduce((current, edit, index) => {
    try {
      return editBlocks(current, edit);
    } catch (e) {
      if (edits.length === 1) {
        throw e;
      }

      const earlier = index ? ' An earlier edit in this call may have changed that text.' : '';
      throw new Error(`Edit ${index + 1} of ${edits.length} failed, so none were made: ${(e as Error).message}${earlier}`, { cause: e });
    }
  }, blocks);

  return diffById(blocks, edited, (old, now) => old.text !== now.text || old.tight !== now.tight).map((step): BlockWrite => {
    if (step.kind === 'insert') {
      return { kind: 'insert', id: step.id, after: step.after, text: step.item.text, tight: step.item.tight };
    }

    if (step.kind === 'update') {
      return { kind: 'update', id: step.id, text: step.item.text, tight: step.item.tight };
    }

    return step;
  });
}
