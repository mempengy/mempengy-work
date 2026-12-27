const LCS_CELLS = 2_500_000;

const linesOf = (text: string): string[] => {
  if (!text) {
    return [];
  }

  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') {
    lines.pop();
  } // a final newline ends the last line; it does not start another

  return lines;
};

/** For huge files: the lines both sides have, counted without regard to order. */
function sharedLineCount(oldLines: string[], newLines: string[]): number {
  const seen = new Map<string, number>();
  for (const line of oldLines) {
    seen.set(line, (seen.get(line) ?? 0) + 1);
  }

  let common = 0;
  for (const line of newLines) {
    const count = seen.get(line) ?? 0;
    if (count > 0) {
      common++;
      seen.set(line, count - 1);
    }
  }

  return common;
}

/** The length of the longest common subsequence of the two sides. */
function commonLineCount(oldLines: string[], newLines: string[]): number {
  let prev = new Uint32Array(newLines.length + 1);
  let current = new Uint32Array(newLines.length + 1);
  for (let i = 1; i <= oldLines.length; i++) {
    for (let j = 1; j <= newLines.length; j++) {
      current[j] = oldLines[i - 1] === newLines[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], current[j - 1]);
    }

    [prev, current] = [current, prev];
  }

  return prev[newLines.length];
}

/** How many lines a change adds and removes, like the `+12 -3` of `git diff --stat`. Exact for ordinary files; approximate for huge ones. */
export function lineDelta(before: string, after: string): { added: number; removed: number } {
  let oldLines = linesOf(before);
  let newLines = linesOf(after);
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start++;
  }

  let endA = oldLines.length;
  let endB = newLines.length;
  while (endA > start && endB > start && oldLines[endA - 1] === newLines[endB - 1]) {
    endA--;
    endB--;
  }

  oldLines = oldLines.slice(start, endA);
  newLines = newLines.slice(start, endB);
  if (!oldLines.length || !newLines.length) {
    return { added: newLines.length, removed: oldLines.length };
  }

  // Too big for an exact answer: count lines that appear on one side more often than the other.
  const count = oldLines.length * newLines.length > LCS_CELLS ? sharedLineCount : commonLineCount;
  const common = count(oldLines, newLines);

  return { added: newLines.length - common, removed: oldLines.length - common };
}
