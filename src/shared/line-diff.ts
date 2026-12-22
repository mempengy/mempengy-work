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

/** How many lines a change adds and removes, like the `+12 -3` of `git diff --stat`. Exact for ordinary files; approximate for huge ones. */
export function lineDelta(before: string, after: string): { added: number; removed: number } {
  let a = linesOf(before);
  let b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start++;
  }

  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    (endA--, endB--);
  }

  a = a.slice(start, endA);
  b = b.slice(start, endB);
  if (!a.length || !b.length) {
    return { added: b.length, removed: a.length };
  }

  if (a.length * b.length > LCS_CELLS) {
    // Too big for an exact answer: count lines that appear on one side more often than the other.
    const seen = new Map<string, number>();
    for (const l of a) {
      seen.set(l, (seen.get(l) ?? 0) + 1);
    }

    let common = 0;
    for (const l of b) {
      const n = seen.get(l) ?? 0;
      if (n > 0) {
        (common++, seen.set(l, n - 1));
      }
    }

    return { added: b.length - common, removed: a.length - common };
  }

  let prev = new Uint32Array(b.length + 1);
  let cur = new Uint32Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }

    [prev, cur] = [cur, prev];
  }

  const common = prev[b.length];

  return { added: b.length - common, removed: a.length - common };
}
