import type { DiffHunk, DiffLine } from '@mempengy/shared/features/code-review/common/types';

export interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

export interface WordSegments {
  prefix: string;
  changed: string;
  suffix: string;
}

/** Pairs each run of removed lines with the run of added lines that follows it, so a changed line sits beside its old version. */
export function buildSplitRows(lines: readonly DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.kind === 'context') {
      rows.push({ left: line, right: line });
      i += 1;
      continue;
    }

    const removed: DiffLine[] = [];
    const added: DiffLine[] = [];
    while (i < lines.length && lines[i].kind === 'del') {
      removed.push(lines[i]);
      i += 1;
    }

    while (i < lines.length && lines[i].kind === 'add') {
      added.push(lines[i]);
      i += 1;
    }

    const rowCount = Math.max(removed.length, added.length);
    for (let j = 0; j < rowCount; j += 1) {
      rows.push({ left: removed[j] ?? null, right: added[j] ?? null });
    }
  }

  return rows;
}

/**
 * Finds the part of a line that changed by trimming what the old and new text share at both ends.
 * Returns null when little is shared, because marking nearly the whole line adds noise.
 */
export function splitChangedWords(oldText: string, newText: string): { old: WordSegments; next: WordSegments } | null {
  if (oldText === newText) {
    return null;
  }

  let start = 0;
  const shortest = Math.min(oldText.length, newText.length);
  while (start < shortest && oldText[start] === newText[start]) {
    start += 1;
  }

  let end = 0;
  while (end < shortest - start && oldText[oldText.length - 1 - end] === newText[newText.length - 1 - end]) {
    end += 1;
  }

  const longest = Math.max(oldText.length, newText.length);
  if ((start + end) / longest < 0.3) {
    return null;
  }

  return {
    old: { prefix: oldText.slice(0, start), changed: oldText.slice(start, oldText.length - end), suffix: oldText.slice(oldText.length - end) },
    next: { prefix: newText.slice(0, start), changed: newText.slice(start, newText.length - end), suffix: newText.slice(newText.length - end) }
  };
}

/** How many unchanged lines lie between two hunks, or before the first one (previous is null). */
export function countHiddenLines(previous: DiffHunk | null, next: DiffHunk): number {
  const previousEnd = previous ? previous.newStart + previous.newCount : 1;

  return Math.max(0, next.newStart - previousEnd);
}

/** Text after the closing @@ of a hunk header, which git fills with the enclosing function or section. */
export function hunkSection(header: string): string {
  const closing = header.indexOf('@@', 2);

  return closing === -1 ? '' : header.slice(closing + 2).trim();
}

/** Maps each removed and added line to the part of it that changed, for lines that have a partner on the other side. */
export function mapChangedWords(rows: readonly SplitRow[]): Map<DiffLine, WordSegments> {
  const segmentsByLine = new Map<DiffLine, WordSegments>();
  for (const row of rows) {
    if (row.left?.kind === 'del' && row.right?.kind === 'add') {
      const words = splitChangedWords(row.left.content, row.right.content);
      if (words) {
        segmentsByLine.set(row.left, words.old);
        segmentsByLine.set(row.right, words.next);
      }
    }
  }

  return segmentsByLine;
}

/** A hunk with everything its rows need worked out once, so drawing it again costs nothing but the drawing. */
export interface PreparedHunk {
  hunk: DiffHunk;
  rows: SplitRow[];
  segmentsByLine: Map<DiffLine, WordSegments>;
  hiddenLines: number;
  section: string;
  /** The first and last line of the new file between this hunk and the one before it, when there are lines between them. */
  gapStart: number;
  gapEnd: number;
  /** How far the new numbering runs ahead of the old one in that gap. */
  offset: number;
}

export function prepareHunks(hunks: readonly DiffHunk[]): PreparedHunk[] {
  return hunks.map((hunk, index) => {
    const rows = buildSplitRows(hunk.lines);

    return {
      hunk,
      rows,
      segmentsByLine: mapChangedWords(rows),
      hiddenLines: countHiddenLines(index === 0 ? null : hunks[index - 1], hunk),
      section: hunkSection(hunk.header),
      gapStart: index === 0 ? 1 : hunks[index - 1].newStart + hunks[index - 1].newCount,
      gapEnd: hunk.newStart - 1,
      offset: hunk.newStart - hunk.oldStart
    };
  });
}
