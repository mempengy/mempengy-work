import type { DiffFile, DiffLine } from '@mempengy/shared/features/code-review/common/types';

export const STATUS_DOT: Record<DiffFile['status'], string> = {
  added: 'bg-success',
  modified: 'bg-warning',
  deleted: 'bg-danger',
  renamed: 'bg-primary'
};

export const DIFFSTAT_SQUARES = 5;
const LARGE_DIFF_LINES = 2000;
const LARGE_DIFF_LINE_LENGTH = 2000;

/** Counts the lines of a file's diff and reports whether it is big enough, or has lines long enough, to stall the page. */
export function measureDiff(file: DiffFile): { lineCount: number; isLarge: boolean } {
  let lineCount = 0;
  let hasLongLine = false;
  for (const hunk of file.hunks) {
    lineCount += hunk.lines.length;
    hasLongLine = hasLongLine || hunk.lines.some((entry) => entry.content.length > LARGE_DIFF_LINE_LENGTH);
  }

  return { lineCount, isLarge: lineCount > LARGE_DIFF_LINES || hasLongLine };
}

export function diffstatSquares(additions: number, deletions: number): Array<'add' | 'del' | 'none'> {
  const total = additions + deletions;
  if (total === 0) {
    return Array.from({ length: DIFFSTAT_SQUARES }, () => 'none' as const);
  }

  const addCount = Math.round((additions / total) * DIFFSTAT_SQUARES);
  const delCount = Math.min(DIFFSTAT_SQUARES - addCount, Math.max(deletions > 0 ? 1 : 0, Math.round((deletions / total) * DIFFSTAT_SQUARES)));

  return Array.from({ length: DIFFSTAT_SQUARES }, (_, i) => squareKind(i, addCount, delCount));
}

function squareKind(index: number, addCount: number, delCount: number): 'add' | 'del' | 'none' {
  if (index < addCount) {
    return 'add';
  }

  return index < addCount + delCount ? 'del' : 'none';
}

export const SQUARE_CLASS = { add: 'bg-success', del: 'bg-danger', none: 'bg-border' } as const;

export function linePrefix(kind: DiffLine['kind']): string {
  if (kind === 'add') {
    return '+';
  }

  return kind === 'del' ? '-' : ' ';
}
