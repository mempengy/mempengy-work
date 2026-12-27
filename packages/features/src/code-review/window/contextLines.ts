import type { DiffLine } from '@mempengy/shared/features/code-review/common/types';
import type { PreparedHunk } from './diffRows';

/** How many unchanged lines have been opened at each end of the gap before a hunk. */
export interface GapFill {
  /** Opened just above the hunk, growing upward. */
  up: number;
  /** Opened just below the hunk before it, growing downward. */
  down: number;
}

export type ExpandDirection = 'up' | 'down' | 'all';

export const NO_FILL: GapFill = { up: 0, down: 0 };
export const EXPAND_STEP = 20;

function contextLine(prepared: PreparedHunk, number: number, fileLines: readonly string[]): DiffLine {
  return { kind: 'context', oldLine: number - prepared.offset, newLine: number, content: fileLines[number - 1] ?? '' };
}

function range(prepared: PreparedHunk, from: number, to: number, fileLines: readonly string[]): DiffLine[] {
  const lines: DiffLine[] = [];
  for (let number = from; number <= to; number += 1) {
    lines.push(contextLine(prepared, number, fileLines));
  }

  return lines;
}

/** The unchanged lines opened so far above and below the gap's middle, and how many are still closed. */
export function openedLines(prepared: PreparedHunk, fill: GapFill, fileLines: readonly string[]): { top: DiffLine[]; bottom: DiffLine[]; remaining: number } {
  const remaining = Math.max(0, prepared.hiddenLines - fill.up - fill.down);

  return {
    top: range(prepared, prepared.gapStart, prepared.gapStart + fill.down - 1, fileLines),
    bottom: range(prepared, prepared.gapEnd - fill.up + 1, prepared.gapEnd, fileLines),
    remaining
  };
}

/** The fill after opening more of the gap: a step of lines toward one end, or everything that is left. */
export function growFill(prepared: PreparedHunk, fill: GapFill, direction: ExpandDirection): GapFill {
  const remaining = Math.max(0, prepared.hiddenLines - fill.up - fill.down);
  if (direction === 'all') {
    return { up: fill.up + remaining, down: fill.down };
  }

  const step = Math.min(EXPAND_STEP, remaining);

  return direction === 'up' ? { up: fill.up + step, down: fill.down } : { up: fill.up, down: fill.down + step };
}
