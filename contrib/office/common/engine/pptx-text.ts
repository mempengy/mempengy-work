import type { Theme } from './pptx-theme';

/** Font size that keeps a list readable: fewer, shorter lines get larger text. */
export function fitSize(lines: string[], base = 22, min = 14, boxH = 4.6): number {
  const chars = lines.reduce((total, line) => total + Math.max(1, Math.ceil(line.trim().length / 70)), 0); // wrapped lines at ~70 chars
  let size = base;
  while (size > min && chars * (size / 72) * 1.55 > boxH) {
    size -= 1;
  }

  return size;
}

export const items = (lines: string[], theme: Theme, size: number) =>
  lines.map((line) => {
    const sub = /^\s{2,}/.test(line);

    return {
      text: line.trim(),
      options: {
        bullet: sub ? { indent: 18 } : { indent: 18 },
        indentLevel: sub ? 1 : 0,
        fontSize: sub ? size - 4 : size,
        color: sub ? theme.muted : theme.text,
        breakLine: true,
        paraSpaceAfter: 8
      }
    };
  });

/** A number format with as many decimals as the data has (up to 4), so a label never rounds 1.4 to "1". */
export function numberFormat(values: number[], prefix = '', suffix = ''): string {
  const decimals = Math.max(0, ...values.map((value) => (String(Number(value.toFixed(4))).split('.')[1] ?? '').length));
  const literal = (text: string) => (text ? `"${text.replace(/"/g, '')}"` : '');

  return `${literal(prefix)}${decimals ? `#,##0.${'0'.repeat(decimals)}` : '#,##0'}${literal(suffix)}`;
}
