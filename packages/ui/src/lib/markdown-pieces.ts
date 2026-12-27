/**
 * Splits Markdown into top-level pieces that each parse the same alone as they do in the whole text, so a streaming reply can
 * parse only its last piece again as words arrive, and keep the finished ones as they were drawn.
 *
 * A piece ends at a blank line outside a code fence, when the next line starts a block of its own. It does not end before an
 * indented line or a list item, which can belong to the block before it (a loose list, a list item's second paragraph, indented
 * code). Text with a link reference or footnote definition stays whole: a definition is read by text in other pieces.
 */

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const DEFINITION = /^ {0,3}\[[^\]\n]+\]:/m;
const LIST_ITEM = /^ {0,3}([-*+]|\d{1,9}[.)])(\s|$)/;
const INDENTED = /^(\t| )/;

/** Whether a line can only start a new block, so the blank line before it ends the piece. */
const startsOwnBlock = (line: string) => !INDENTED.test(line) && !LIST_ITEM.test(line);

/** The code fence still open after `line`, given the one open before it, or null when none is. */
function fenceAfter(open: string | null, line: string): string | null {
  const marker = FENCE.exec(line)?.[1];
  if (!marker) {
    return open;
  }

  if (open === null) {
    return marker;
  }

  const closes = marker[0] === open[0] && marker.length >= open.length && line.trim() === marker;

  return closes ? null : open;
}

export function splitMarkdown(text: string): string[] {
  if (DEFINITION.test(text)) {
    return [text];
  }

  const pieces: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  let isAfterBlank = false;

  for (const line of text.split('\n')) {
    const isBlank = line.trim() === '';
    if (fence === null && isAfterBlank && !isBlank && startsOwnBlock(line) && current.length > 0) {
      pieces.push(current.join('\n').replace(/\n+$/, ''));
      current = [];
    }

    fence = fenceAfter(fence, line);
    isAfterBlank = fence === null && isBlank;
    // A blank line before anything else of a piece belongs to no piece.
    if (!(isAfterBlank && current.length === 0)) {
      current.push(line);
    }
  }

  if (current.length > 0 || pieces.length === 0) {
    pieces.push(current.join('\n'));
  }

  return pieces;
}
