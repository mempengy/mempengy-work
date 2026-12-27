/**
 * What the parts of a spreadsheet and a deck are called: a range of cells, or a slide. The core asks these rules through `partRules`
 * and knows nothing of either.
 */
import { PAGE_ONLY, placeless, type PartRules } from '@mempengy/feature-api/main';
import type { Artifact } from '@mempengy/shared/feature-api/shared';
import type { CellWrite } from '@mempengy/shared/features/office/common/live';

const nameOfPart = (part: string, prefix: string) => (part.startsWith(prefix) ? part.slice(prefix.length) : null);

/** A block of cells, by column and row numbers. */
interface Cells {
  sheet: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const columnNumber = (letters: string) => [...letters.toUpperCase()].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0);

const columnLetters = (column: number): string =>
  column > 0 ? columnLetters(Math.floor((column - 1) / 26)) + String.fromCharCode(65 + ((column - 1) % 26)) : '';

const ADDRESS = /^\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?(\d+))?$/;
const unquoted = (sheet: string) => sheet.trim().replace(/^'(.*)'$/, '$1');

/** `Sheet!A1:C9` or `Sheet!B2`; null when it is not one. */
function cellsOf(range: string): Cells | null {
  const bang = range.lastIndexOf('!');
  const found = ADDRESS.exec(range.slice(bang + 1).trim());
  if (bang < 1 || !found) {
    return null;
  }

  const [, column, row, lastColumn = column, lastRow = row] = found;
  const columns = [columnNumber(column), columnNumber(lastColumn)];
  const rows = [Number(row), Number(lastRow)];

  return {
    sheet: unquoted(range.slice(0, bang)),
    left: Math.min(...columns),
    right: Math.max(...columns),
    top: Math.min(...rows),
    bottom: Math.max(...rows)
  };
}

const isSameSheet = (first: string, second: string) => first.toLowerCase() === second.toLowerCase();

const doCellsMeet = (first: Cells, second: Cells) =>
  isSameSheet(first.sheet, second.sheet) &&
  first.left <= second.right &&
  second.left <= first.right &&
  first.top <= second.bottom &&
  second.top <= first.bottom;

/** The range that just holds these cells, as a part; null when an address is not one. */
export function rangePartOf(sheet: string, cells: CellWrite[]): string | null {
  const blocks = cells.map(({ cell }) => cellsOf(`${sheet}!${cell}`));
  if (!blocks.length || blocks.some((block) => !block)) {
    return null;
  }

  const found = blocks as Cells[];
  const first = `${columnLetters(Math.min(...found.map((block) => block.left)))}${Math.min(...found.map((block) => block.top))}`;
  const last = `${columnLetters(Math.max(...found.map((block) => block.right)))}${Math.max(...found.map((block) => block.bottom))}`;

  return `range:${sheet}!${first === last ? first : `${first}:${last}`}`;
}

/** Whether writing these cells changes the claimed part. */
export function isCellWriteIn(part: string, sheet: string, cells: CellWrite[]): boolean {
  if (part === 'page') {
    return true;
  }

  const claimed = cellsOf(nameOfPart(part, 'range:') ?? '');

  return (
    !!claimed &&
    cells.some(({ cell }) => {
      const written = cellsOf(`${sheet}!${cell}`);

      return !written || doCellsMeet(claimed, written);
    })
  );
}

const titlesOf = (markdown: string) => [...markdown.matchAll(/^## (.+)$/gm)].map((found) => found[1].trim());
const slideCount = (markdown: string) => [...markdown.matchAll(/^## Slide (\d+)/gm)].length;

function officePartOf(part: string, { format, markdown }: Pick<Artifact, 'format' | 'markdown'>): string | null {
  const slide = /^slide:\s*(\d+)$/i.exec(part)?.[1];
  if (format === 'pptx' && slide) {
    const number = Number(slide);

    return number >= 1 && number <= slideCount(markdown) ? `slide:${number}` : null;
  }

  const range = /^range:\s*(.+)$/i.exec(part)?.[1];
  const cells = format === 'xlsx' && range ? cellsOf(range) : null;
  const sheet = cells && titlesOf(markdown).find((title) => isSameSheet(title, cells.sheet));

  return cells && sheet
    ? `range:${sheet}!${range!
        .slice(range!.lastIndexOf('!') + 1)
        .trim()
        .toUpperCase()}`
    : null;
}

/** The parts of a spreadsheet are ranges of cells; the parts of a deck are slides. */
export const officePartRules: PartRules = {
  describe({ format, markdown }) {
    if (format === 'pptx') {
      return `page, or slide:1 to slide:${slideCount(markdown)}`;
    }

    return format === 'xlsx' ? `page, or range:<Sheet>!<A1:C9> on one of these sheets: ${titlesOf(markdown).join(', ')}` : 'page';
  },
  find(part, artifact) {
    const office = officePartOf(part, artifact);

    return office ? placeless(office) : null;
  },
  changed: () => PAGE_ONLY,
  overlaps(first, second) {
    const cells = cellsOf(nameOfPart(first, 'range:') ?? '');
    const others = cellsOf(nameOfPart(second, 'range:') ?? '');

    return cells && others ? doCellsMeet(cells, others) : undefined;
  }
};
