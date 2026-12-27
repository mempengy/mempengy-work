/**
 * Block IDs for documents. A block's ID is given when it is made and kept as it is edited and moved. A whole text written over a
 * document makes every block new.
 */

export interface Identified<Id = string> {
  id: Id;
  text: string;
}

/** The block ID of a part that is not a block of a document (a slide, a cell range, a node, a page). */
export const NO_BLOCK = '';

const HEADING = /^(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;

/** The level and words of a heading block; null for any other block. */
export function headingOf(text: string): { level: number; title: string } | null {
  const found = HEADING.exec(text);

  return found ? { level: found[1].length, title: found[2] ?? '' } : null;
}

/** The blocks a lock on `id` covers: a heading's covers its section, any other its own block. Empty when the block is gone. */
export function extentOf(blocks: Identified[], id: string): Identified[] {
  const start = blocks.findIndex((block) => block.id === id);
  if (start < 0) {
    return [];
  }

  const heading = headingOf(blocks[start].text);
  if (!heading) {
    return [blocks[start]];
  }

  const next = blocks.findIndex((block, i) => i > start && (headingOf(block.text)?.level ?? 7) <= heading.level);

  return blocks.slice(start, next < 0 ? blocks.length : next);
}

/** A block's first words as the page shows them, to name it by. */
export const excerptOf = (text: string) =>
  text
    .split('\n')[0]
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:>|[-*+]|\d+[.)]|```\w*)\s*/, '')
    .replace(/^\s*\||\|\s*$/g, '')
    .replace(/[*_`\\]/g, '')
    .trim()
    .slice(0, 40)
    .trim();
