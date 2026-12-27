export interface DiffLine {
  kind: ' ' | '+' | '-';
  text: string;
}

/** Line diff by longest common subsequence. Fine for files up to a few thousand lines. */
export function diffLines(before: string, after: string): DiffLine[] {
  const oldLines = before === '' ? [] : before.replace(/\n$/, '').split('\n');
  const newLines = after === '' ? [] : after.replace(/\n$/, '').split('\n');
  const oldCount = oldLines.length;
  const newCount = newLines.length;
  const table: Uint16Array[] = Array.from({ length: oldCount + 1 }, () => new Uint16Array(newCount + 1));
  for (let i = oldCount - 1; i >= 0; i--) {
    for (let j = newCount - 1; j >= 0; j--) {
      table[i][j] = oldLines[i] === newLines[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < oldCount && j < newCount) {
    if (oldLines[i] === newLines[j]) {
      (out.push({ kind: ' ', text: oldLines[i++] }), j++);
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      out.push({ kind: '-', text: oldLines[i++] });
    } else {
      out.push({ kind: '+', text: newLines[j++] });
    }
  }

  while (i < oldCount) {
    out.push({ kind: '-', text: oldLines[i++] });
  }

  while (j < newCount) {
    out.push({ kind: '+', text: newLines[j++] });
  }

  return out;
}
