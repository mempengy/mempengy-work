/**
 * What the parts of an artifact are called, and what a claim on one keeps others from doing. A claim on a document section covers the
 * section under that heading, its subsections included (and every section so headed); a claim on the page covers everything.
 */
import { findSections, headings, normalizeHeading, ownSections } from '../../../shared/outline';
import { parseFlow } from '../../../shared/flow';
import type { CellWrite } from '../../../shared/office';
import type { Artifact } from '../../../shared/ipc';

type Claimable = Pick<Artifact, 'kind' | 'format' | 'markdown'>;

const headingOfPart = (part: string) => (part.startsWith('heading:') ? part.slice('heading:'.length) : null);
const nameOfPart = (part: string, prefix: string) => (part.startsWith(prefix) ? part.slice(prefix.length) : null);

/** Whether two spellings name the same part. */
export const isSamePart = (first: string, second: string): boolean => normalizeHeading(first) === normalizeHeading(second);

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

function flowNodeIds(markdown: string): string[] {
  try {
    return parseFlow(markdown).nodes.map((node) => node.id);
  } catch {
    return [];
  }
}

/** The parts an artifact has, in words, for a claim that names none of them. */
function describeParts({ kind, format, markdown }: Claimable): string {
  if (kind === 'doc') {
    return ['page', ...new Set(headings(markdown).map((heading) => `heading:${heading}`))].join(', ');
  }

  if (kind === 'flow') {
    return ['page', ...flowNodeIds(markdown).map((id) => `node:${id}`)].join(', ');
  }

  if (format === 'pptx') {
    return `page, or slide:1 to slide:${slideCount(markdown)}`;
  }

  if (format === 'xlsx') {
    return `page, or range:<Sheet>!<A1:C9> on one of these sheets: ${titlesOf(markdown).join(', ')}`;
  }

  return 'page';
}

function officePartOf(part: string, { format, markdown }: Claimable): string | null {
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

function findPart(part: string, artifact: Claimable): string | null {
  if (part.toLowerCase() === 'page') {
    return 'page';
  }

  const heading = /^heading:\s*(.+)$/i.exec(part)?.[1];
  if (artifact.kind === 'doc' && heading) {
    const found = headings(artifact.markdown).find((candidate) => normalizeHeading(candidate) === normalizeHeading(heading));

    return found === undefined ? null : `heading:${found}`;
  }

  const node = /^node:\s*(.+)$/i.exec(part)?.[1];
  if (artifact.kind === 'flow' && node) {
    return flowNodeIds(artifact.markdown).includes(node) ? `node:${node}` : null;
  }

  return artifact.kind === 'office' ? officePartOf(part, artifact) : null;
}

/** The part a claim means, spelled as it is kept. Throws, saying what there is, when the artifact has no such part. */
export function resolvePart(raw: string, artifact: Claimable): string {
  const found = findPart(raw.trim(), artifact);
  if (!found) {
    throw new Error(`There is no part "${raw.trim()}" in this artifact. Its parts are: ${describeParts(artifact)}.`);
  }

  return found;
}

const sectionsText = (markdown: string, heading: string) =>
  findSections(markdown, heading)
    .map((section) => markdown.slice(section.start, section.end).trim())
    .join('\n\n');

/** A node with its edges, as text to compare. */
function nodeText(markdown: string, id: string): string {
  try {
    const { nodes, edges } = parseFlow(markdown);
    const node = nodes.find((candidate) => candidate.id === id);

    return JSON.stringify([node && { ...node, x: undefined, y: undefined }, edges.filter((edge) => edge.source === id || edge.target === id)]);
  } catch {
    return markdown;
  }
}

/** Whether a rewrite of an artifact's text from `before` to `after` changes the claimed part. */
export function changesPart(part: string, before: string, after: string): boolean {
  const heading = headingOfPart(part);
  if (heading !== null) {
    return sectionsText(before, heading) !== sectionsText(after, heading);
  }

  const node = nameOfPart(part, 'node:');
  if (node !== null) {
    return nodeText(before, node) !== nodeText(after, node);
  }

  return part === 'page' && before !== after;
}

/**
 * The parts a rewrite changed, for the writer to hold: the sections whose own text changed (the title's is left out, since holding it
 * holds the whole document), the nodes, or the page.
 */
export function changedParts(kind: Artifact['kind'], before: string, after: string): string[] {
  if (before === after) {
    return [];
  }

  if (kind === 'doc') {
    const old = ownSections(before);

    return ownSections(after)
      .filter(({ heading, level, body }) => level > 1 && !old.some((section) => section.heading === heading && section.body === body))
      .map(({ heading }) => `heading:${heading}`);
  }

  if (kind === 'flow') {
    return flowNodeIds(after)
      .filter((id) => nodeText(before, id) !== nodeText(after, id))
      .map((id) => `node:${id}`);
  }

  return ['page'];
}

/** Whether two parts of one artifact cover some of the same thing, so that two agents could not work on them side by side. */
export function doPartsOverlap(first: string, second: string, markdown: string): boolean {
  if (first === 'page' || second === 'page' || isSamePart(first, second)) {
    return true;
  }

  const [cells, others] = [first, second].map((part) => cellsOf(nameOfPart(part, 'range:') ?? ''));
  if (cells && others) {
    return doCellsMeet(cells, others);
  }

  const [spans, otherSpans] = [first, second].map((part) => {
    const heading = headingOfPart(part);

    return heading === null ? [] : findSections(markdown, heading);
  });

  return spans.some((one) => otherSpans.some((other) => one.start < other.end && other.start < one.end));
}
