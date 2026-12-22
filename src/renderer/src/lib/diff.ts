export interface DiffLine {
  kind: ' ' | '+' | '-';
  text: string;
}

/** Line diff by longest common subsequence. Fine for files up to a few thousand lines. */
export function diffLines(a: string, b: string): DiffLine[] {
  const x = a === '' ? [] : a.replace(/\n$/, '').split('\n');
  const y = b === '' ? [] : b.replace(/\n$/, '').split('\n');
  const n = x.length;
  const m = y.length;
  const t: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      t[i][j] = x[i] === y[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      (out.push({ kind: ' ', text: x[i++] }), j++);
    } else if (t[i + 1][j] >= t[i][j + 1]) {
      out.push({ kind: '-', text: x[i++] });
    } else {
      out.push({ kind: '+', text: y[j++] });
    }
  }

  while (i < n) {
    out.push({ kind: '-', text: x[i++] });
  }

  while (j < m) {
    out.push({ kind: '+', text: y[j++] });
  }

  return out;
}
