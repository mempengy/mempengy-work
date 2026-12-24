/**
 * Block IDs for documents. A block's ID is given when it is made and kept as it is edited and moved. When a whole text is written
 * instead of operations on blocks, the old blocks are matched with the new ones by guess, and a block that goes on keeps its ID.
 */
import { diffBlocks, loose } from './block-merge';

export interface Identified<Id = string> {
  id: Id;
  text: string;
}

/** The block ID of a part that is not a block of a document (a slide, a cell range, a node, a page). */
export const NO_BLOCK = '';

/** Two blocks sharing this much of the words of the shorter one are one block edited, not one swapped for another. */
const SAME_BLOCK = 0.5;

const HEADING = /^(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;

/** The level and words of a heading block; null for any other block. */
export function headingOf(text: string): { level: number; title: string } | null {
  const found = HEADING.exec(text);

  return found ? { level: found[1].length, title: found[2] ?? '' } : null;
}

const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu));

function isAlike(first: string, second: string) {
  const words = wordsOf(first);
  const others = wordsOf(second);
  const shared = [...words].filter((word) => others.has(word)).length;

  return shared > 0 && shared >= Math.min(words.size, others.size) * SAME_BLOCK;
}

/** Which new block goes on from which old one, inside one stretch that changed. Pairs keep their order. */
function pairHunk<Id>(removed: Identified<Id>[], inserted: string[], kept: (Id | null)[], newFrom: number) {
  const isOneForOne = removed.length === inserted.length;
  const isPair = (before: string, after: string, i: number, j: number) => {
    if (!!headingOf(before) !== !!headingOf(after)) {
      return false;
    }

    // A heading renamed shares no words with what it was.
    return (isOneForOne && i === j) || isAlike(before, after) || (!!headingOf(before) && headingOf(before)!.level === headingOf(after)!.level);
  };

  let next = 0;
  removed.forEach((block, i) => {
    const j = inserted.findIndex((text, at) => at >= next && isPair(block.text, text, i, at));
    if (j >= 0) {
      kept[newFrom + j] = block.id;
      next = j + 1;
    }
  });
}

/** For each new block, the ID of the old block it goes on from, or null when it is new. */
export function matchBlocks<Id>(old: Identified<Id>[], texts: string[]): (Id | null)[] {
  const oldTexts = old.map((block) => block.text);
  const hunks = diffBlocks(oldTexts, texts, (first, second) => loose(first) === loose(second));
  const kept: (Id | null)[] = texts.map(() => null);
  let i = 0;
  let j = 0;
  for (const hunk of [...hunks, { from: old.length, to: old.length, insert: [] as string[] }]) {
    while (i < hunk.from) {
      kept[j++] = old[i++].id;
    }

    pairHunk(old.slice(hunk.from, hunk.to), hunk.insert, kept, j);
    i = hunk.to;
    j += hunk.insert.length;
  }

  // A block taken from one place and put down at another, word for word, is the same block.
  const used = new Set(kept);
  const moved = old.filter((block) => !used.has(block.id));
  texts.forEach((text, at) => {
    if (kept[at] === null) {
      const found = moved.findIndex((block) => loose(block.text) === loose(text));
      if (found >= 0) {
        kept[at] = moved.splice(found, 1)[0].id;
      }
    }
  });

  return kept;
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
