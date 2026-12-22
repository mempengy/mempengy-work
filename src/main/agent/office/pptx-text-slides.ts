import { CW, H, MX } from './pptx-layouts';
import { heading, top } from './pptx-page';
import { fitSize, items } from './pptx-text';
import type { Theme } from './pptx-theme';
import type { Page } from './pptx-page';

export function bulletsSlide({ slide, theme, spec: sp }: Page) {
  heading({ slide, theme }, sp.title, sp.subtitle);
  const lines = sp.bullets ?? [];
  const bodyTop = top(sp.subtitle);
  slide.addText(items(lines, theme, fitSize(lines, 30, 16, H - bodyTop - 0.9)), {
    x: MX + 0.25,
    y: bodyTop,
    w: CW - 0.25,
    h: H - bodyTop - 0.9,
    fontFace: theme.body,
    valign: 'top',
    fit: 'shrink'
  });
}

interface Column {
  title: string | undefined;
  lines: string[];
  left: number;
  top: number;
  width: number;
}

function column({ slide, theme }: Pick<Page, 'slide' | 'theme'>, { title, lines, left, top: columnTop, width }: Column) {
  slide.addShape('roundRect', {
    x: left,
    y: columnTop,
    w: width,
    h: H - columnTop - 0.9,
    fill: { color: theme.panel },
    line: { color: theme.panel, width: 0 },
    rectRadius: 0.08
  });
  let cy = columnTop + 0.2;
  if (title) {
    slide.addText(title, {
      x: left + 0.25,
      y: cy,
      w: width - 0.5,
      h: 0.5,
      fontFace: theme.heading,
      fontSize: 22,
      bold: true,
      color: theme.accent,
      valign: 'middle'
    });
    cy += 0.6;
  }

  slide.addText(items(lines, theme, fitSize(lines, 24, 15, H - cy - 1.1)), {
    x: left + 0.25,
    y: cy,
    w: width - 0.5,
    h: H - cy - 1.1,
    fontFace: theme.body,
    valign: 'top',
    fit: 'shrink'
  });
}

export function twoColumnSlide({ slide, theme, spec: sp }: Page) {
  heading({ slide, theme }, sp.title, sp.subtitle);
  const bodyTop = top(sp.subtitle);
  const colW = (CW - 0.5) / 2;
  column({ slide, theme }, { title: sp.leftTitle, lines: sp.left ?? [], left: MX, top: bodyTop, width: colW });
  column({ slide, theme }, { title: sp.rightTitle, lines: sp.right ?? [], left: MX + colW + 0.5, top: bodyTop, width: colW });
}

function tableFontSize(rowCount: number): number {
  if (rowCount > 10) {
    return 13;
  }

  return rowCount > 6 ? 16 : 20;
}

const isNumberCell = (cell: string) => /^[-+]?[\d.,%$€£]+[kKmMbB]?$/.test(cell.trim());

/** The first row in the accent colour, the rest banded, with numbers to the right. */
function tableRows(rows: string[][], theme: Theme) {
  const headerColor = theme.dark ? theme.bg : 'FFFFFF';
  const bandColor = (row: number) => (row % 2 ? theme.bg : theme.panel);

  return rows.map((row, ri) =>
    row.map((cell) => ({
      text: cell,
      options: {
        bold: ri === 0,
        color: ri === 0 ? headerColor : theme.text,
        fill: { color: ri === 0 ? theme.accent : bandColor(ri) },
        align: ri > 0 && isNumberCell(cell) ? ('right' as const) : ('left' as const),
        fontFace: theme.body,
        fontSize: tableFontSize(rows.length),
        valign: 'middle' as const,
        margin: [0.06, 0.12, 0.06, 0.12] as [number, number, number, number]
      }
    }))
  );
}

export function tableSlide({ slide, theme, spec: sp }: Page) {
  heading({ slide, theme }, sp.title, sp.subtitle);
  const rows = sp.rows ?? [];
  const bodyTop = top(sp.subtitle);
  slide.addTable(tableRows(rows, theme), {
    x: MX,
    y: bodyTop,
    w: CW,
    border: { type: 'solid', pt: 0.5, color: theme.dark ? '2C3A50' : 'DDE2EA' },
    rowH: Math.min(0.8, (H - bodyTop - 1) / Math.max(rows.length, 1))
  });
}
