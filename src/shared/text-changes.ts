/** What changed between two texts, as stretches of the old one and what stands in their place. */
import { diffBlocks, type Hunk } from './block-merge';

/** `old[from, to)` became `new[newFrom, newTo)`. Everything between changes is the same in both. */
export interface Change {
  from: number;
  to: number;
  newFrom: number;
  newTo: number;
}

/** The most pairs compared at once. Past it, a stretch counts as replaced whole: a rewrite must not stall the app. */
const MAX_PAIRS = 1_000_000;
/** Two words sharing this much of the longer one are one word corrected, not one swapped for another. */
const SAME_WORD = 0.5;

const LINES = /[^\n]*\n|[^\n]+$/g;
const WORDS = /[\p{L}\p{N}]+|[^\p{L}\p{N}]/gu;

const equals = (first: string, second: string) => first === second;

/**
 * The hunks between two lists. The same start and end, which is nearly all of it while typing, are set aside first: always for
 * lines, and for words only when there are too many to compare. A shared end such as ` |` could belong to any of several rows.
 */
function hunksOf(left: string[], right: string[]): Hunk<string>[] {
  if (left.length * right.length <= MAX_PAIRS && left.length + right.length > 0 && !left.some((piece) => piece.endsWith('\n') && piece.length > 1)) {
    return diffBlocks(left, right, equals);
  }

  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) {
    start++;
  }

  let end = 0;
  while (end < left.length - start && end < right.length - start && left[left.length - 1 - end] === right[right.length - 1 - end]) {
    end++;
  }

  const middle = left.slice(start, left.length - end);
  const other = right.slice(start, right.length - end);
  if (!middle.length && !other.length) {
    return [];
  }

  const hunks = middle.length * other.length > MAX_PAIRS ? [{ from: 0, to: middle.length, insert: other }] : diffBlocks(middle, other, equals);

  return hunks.map((hunk) => ({ from: hunk.from + start, to: hunk.to + start, insert: hunk.insert }));
}

/** Changes between two texts cut into the same kind of pieces, at character offsets from `at` and `newAt`. */
function changesBy(pieces: RegExp, before: string, after: string, { at, newAt }: { at: number; newAt: number }): Change[] {
  const left = before.match(pieces) ?? [];
  const right = after.match(pieces) ?? [];
  const offsets = [0];
  for (const piece of left) {
    offsets.push(offsets[offsets.length - 1] + piece.length);
  }

  // How far the new text has run ahead of the old at the start of each hunk.
  let shift = 0;

  return hunksOf(left, right).map((hunk) => {
    const removed = offsets[hunk.to] - offsets[hunk.from];
    const added = hunk.insert.join('').length;
    const from = at + offsets[hunk.from];
    const newFrom = newAt + offsets[hunk.from] + shift;
    shift += added - removed;

    return { from, to: from + removed, newFrom, newTo: newFrom + added };
  });
}

/** A corrected word is compared letter by letter, so that the letters it keeps still count. */
function refineWord(before: string, after: string, change: Change): Change[] {
  const removed = before.slice(change.from, change.to);
  const added = after.slice(change.newFrom, change.newTo);
  const isOneWord = /^[\p{L}\p{N}]+$/u.test(removed) && /^[\p{L}\p{N}]+$/u.test(added);
  if (!isOneWord) {
    return [change];
  }

  const letters = changesBy(/./gsu, removed, added, { at: change.from, newAt: change.newFrom });
  const kept = removed.length - letters.reduce((sum, letter) => sum + letter.to - letter.from, 0);

  return kept >= Math.max(removed.length, added.length) * SAME_WORD ? letters : [change];
}

/** A table row or list item: a line that stands on its own, so it is compared with its own successor. */
const ROW = /^\s*(?:\||[-*+]\s|\d+[.)]\s)/;

const isRows = (text: string) => (text.match(LINES) ?? []).every((line) => !line.trim() || ROW.test(line));

/** Whether two rows share at least half the words of the shorter one. */
function isSameRow(first: string, second: string) {
  const words = first.match(/[\p{L}\p{N}]+/gu) ?? [];
  const others = new Set(second.match(/[\p{L}\p{N}]+/gu));
  const shared = words.filter((word) => others.has(word)).length;

  return shared > 0 && shared >= Math.min(words.length, others.size) * SAME_WORD;
}

/**
 * Cuts a change to several rows into one change for each pair of rows that match, and the rest. Compared as one stretch, the
 * `|` and markers that every row has would be matched across rows.
 */
function byRow(before: string, after: string, change: Change): Change[] {
  const removed = before.slice(change.from, change.to);
  const added = after.slice(change.newFrom, change.newTo);
  const left = removed.match(LINES) ?? [];
  const right = added.match(LINES) ?? [];
  if (left.length + right.length < 3 || !isRows(removed) || !isRows(added)) {
    return [change];
  }

  const parts: Change[] = [];
  const at = { i: 0, j: 0, from: change.from, newFrom: change.newFrom };
  const take = (lines: number, others: number) => {
    const from = at.from;
    const newFrom = at.newFrom;
    at.from += left.slice(at.i, (at.i += lines)).join('').length;
    at.newFrom += right.slice(at.j, (at.j += others)).join('').length;
    if (lines || others) {
      parts.push({ from, to: at.from, newFrom, newTo: at.newFrom });
    }
  };

  for (const hunk of [...diffBlocks(left, right, isSameRow), { from: left.length, to: left.length, insert: [] as string[] }]) {
    while (at.i < hunk.from) {
      take(1, 1);
    }

    take(hunk.to - hunk.from, hunk.insert.length);
  }

  return parts;
}

/** The changes that turn `before` into `after`, in order: by line first, then by word inside the lines that changed. */
export function changesBetween(before: string, after: string): Change[] {
  return changesBy(LINES, before, after, { at: 0, newAt: 0 })
    .flatMap((lines) => byRow(before, after, lines))
    .flatMap((lines) =>
      changesBy(WORDS, before.slice(lines.from, lines.to), after.slice(lines.newFrom, lines.newTo), { at: lines.from, newAt: lines.newFrom }).flatMap((words) =>
        refineWord(before, after, words)
      )
    );
}
