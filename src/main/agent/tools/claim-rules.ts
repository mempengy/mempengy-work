/**
 * What the parts of an artifact are called, and what a claim on one keeps others from doing. A claim on a document section covers the
 * section under that heading, its subsections included (and every section so headed); a claim on the page covers everything.
 */
import { findSections, headings, normalizeHeading } from '../../../shared/outline';
import { excerptOf, extentOf, headingOf, NO_BLOCK, type Identified } from '../../../shared/block-ids';
import { loose, splitBlocks } from '../../../shared/block-merge';
import { parseFlow } from '../../../shared/flow';
import type { CellWrite } from '../../../shared/office';
import type { Artifact } from '../../../shared/ipc';

type Claimable = Pick<Artifact, 'kind' | 'format' | 'markdown'>;

/** A part as it is locked. `blockId` is the document block it is on; `NO_BLOCK` for a part that is not one. */
export interface Part {
  part: string;
  blockId: string;
}

/** A claim means these parts: several when a document uses a heading more than once. */
export interface Named {
  part: string;
  blockIds: string[];
}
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
function describeParts(artifact: Claimable): string {
  return PART_RULES[artifact.kind].describe(artifact);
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

/** What the lock on a block is called. */
export function partOfBlock(text: string): string {
  const heading = headingOf(text);

  return heading ? `heading:${heading.title}` : `block:${excerptOf(text)}`;
}

const headingBlocks = (blocks: Identified[], name: string) =>
  blocks.filter((block) => {
    const heading = headingOf(block.text);

    return !!heading && normalizeHeading(heading.title) === normalizeHeading(name);
  });

/** `Notes` for every section so headed, or `Notes#2` for the second alone. */
function findHeadingPart(wanted: string, blocks: Identified[]): Named | null {
  let found = headingBlocks(blocks, wanted);
  const numbered = /^(.*?)\s*#(\d+)$/.exec(wanted);
  if (!found.length && numbered) {
    const one = headingBlocks(blocks, numbered[1])[Number(numbered[2]) - 1];
    found = one ? [one] : [];
  }

  return found.length ? { part: partOfBlock(found[0].text), blockIds: found.map((block) => block.id) } : null;
}

/** The paragraph, list item, table or code block that says this. */
function findBlockPart(wanted: string, blocks: Identified[]): Named | null {
  const quote = loose(wanted).toLowerCase();
  const found = blocks.filter((block) => !headingOf(block.text) && loose(block.text).toLowerCase().includes(quote));
  if (found.length > 1) {
    throw new Error(`"${wanted}" is in ${found.length} paragraphs. Give more of the words of the one you mean.`);
  }

  return found.length ? { part: partOfBlock(found[0].text), blockIds: [found[0].id] } : null;
}

const placeless = (name: string): Named => ({ part: name, blockIds: [NO_BLOCK] });

/** What each kind of artifact calls its parts. Typed by kind, so a new kind cannot be added without saying what its parts are. */
interface PartRules {
  /** The parts, in words, for a claim that names none of them. */
  describe: (artifact: Claimable) => string;
  /** The part a claim names (never `page`, which every kind has), or null. */
  find: (part: string, artifact: Claimable, blocks: Identified[]) => Named | null;
  /** The parts a rewrite changed. */
  changed: (before: string, after: string, blocks: Identified[]) => Written[];
  /** What to add to the message when a part is not found. */
  hint?: string;
}

const PAGE_ONLY: Written[] = [{ part: 'page', blockId: NO_BLOCK }];

const PART_RULES: Record<Artifact['kind'], PartRules> = {
  doc: {
    describe: ({ markdown }) =>
      `${['page', ...new Set(headings(markdown).map((heading) => `heading:${heading}`))].join(', ')}, or block:<some words of one paragraph>`,
    find(part, _artifact, blocks) {
      const heading = /^heading:\s*(.+)$/i.exec(part)?.[1];
      const quote = /^block:\s*([\s\S]+)$/i.exec(part)?.[1];

      return (heading && findHeadingPart(heading, blocks)) || (quote && findBlockPart(quote, blocks)) || null;
    },
    changed: (before, _after, blocks) =>
      changedBlockParts(
        splitBlocks(before).map((block) => block.text),
        blocks
      ),
    hint: ' Add #1, #2 and so on to a heading that is used twice.'
  },
  flow: {
    describe: ({ markdown }) => ['page', ...flowNodeIds(markdown).map((id) => `node:${id}`)].join(', '),
    find(part, { markdown }) {
      const node = /^node:\s*(.+)$/i.exec(part)?.[1];

      return node && flowNodeIds(markdown).includes(node) ? placeless(`node:${node}`) : null;
    },
    changed: (before, after) =>
      flowNodeIds(after)
        .filter((id) => nodeText(before, id) !== nodeText(after, id))
        .map((id) => ({ part: `node:${id}`, blockId: NO_BLOCK }))
  },
  a2ui: { describe: () => 'page', find: () => null, changed: () => PAGE_ONLY },
  html: { describe: () => 'page', find: () => null, changed: () => PAGE_ONLY },
  office: {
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
    changed: () => PAGE_ONLY
  }
};

function findPart(part: string, artifact: Claimable, blocks: Identified[]): Named | null {
  if (part.toLowerCase() === 'page') {
    return placeless('page');
  }

  return PART_RULES[artifact.kind].find(part, artifact, blocks);
}

/** The parts a claim means, spelled as they are kept. Throws, saying what there is, when the artifact has no such part. */
export function resolvePart(raw: string, artifact: Claimable, blocks: Identified[] = []): Named {
  const found = findPart(raw.trim(), artifact, blocks);
  if (!found) {
    const repeated = PART_RULES[artifact.kind].hint ?? '';
    throw new Error(`There is no part "${raw.trim()}" in this artifact. Its parts are: ${describeParts(artifact)}.${repeated}`);
  }

  return found;
}

/** The part as an agent can name it back: numbered when its heading is used more than once. */
export function labelOf({ part, blockId }: Part, blocks: Identified[]): string {
  const heading = headingOfPart(part);
  if (heading === null || blockId === NO_BLOCK) {
    return part;
  }

  const same = headingBlocks(blocks, heading);
  const index = same.findIndex((block) => block.id === blockId);

  return same.length > 1 && index >= 0 ? `${part}#${index + 1}` : part;
}

/** Whether a rewrite changes what the lock on a block covers, or takes the block away. */
export function isLockChanged(blockId: string, before: Identified[], after: Identified[]): boolean {
  const text = (blocks: Identified[]) =>
    extentOf(blocks, blockId)
      .map((block) => block.text)
      .join('\n\n');

  return text(before) !== text(after);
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
  if (before === after) {
    return false;
  }

  const heading = headingOfPart(part);
  if (heading !== null) {
    return sectionsText(before, heading) !== sectionsText(after, heading);
  }

  const node = nameOfPart(part, 'node:');
  if (node !== null) {
    return nodeText(before, node) !== nodeText(after, node);
  }

  return part === 'page';
}

/** A part a rewrite changed, and what to hold `instead` when another holds some of it. */
export interface Written extends Part {
  instead?: Part[];
}

/** The section each changed block is in, or the block itself before the first section (the title's holds the whole document). */
function changedBlockParts(old: string[], blocks: Identified[]): Written[] {
  const unchanged = [...old];
  const sections = new Map<string, Written>();
  const loners: Written[] = [];
  let section: Identified | undefined;
  for (const block of blocks) {
    const heading = headingOf(block.text);
    if (heading) {
      section = heading.level > 1 ? block : undefined;
    }

    const same = unchanged.indexOf(block.text);
    if (same >= 0) {
      unchanged.splice(same, 1);
      continue;
    }

    const own = { part: partOfBlock(block.text), blockId: block.id };
    if (!section) {
      if (!heading && own.part !== 'block:') {
        loners.push(own);
      }

      continue;
    }

    const held = sections.get(section.id) ?? { part: partOfBlock(section.text), blockId: section.id, instead: [] };
    held.instead!.push(own);
    sections.set(section.id, held);
  }

  return [...loners, ...sections.values()];
}

/**
 * The parts a rewrite changed, for the writer to hold: a document's sections, the nodes, or the page. `old` is a document's
 * blocks before the rewrite, and `blocks` its blocks now.
 */
export function changedParts(kind: Artifact['kind'], before: string, after: string, blocks: Identified[] = []): Written[] {
  if (before === after) {
    return [];
  }

  return PART_RULES[kind].changed(before, after, blocks);
}

/** Whether two parts of one artifact cover some of the same thing, so that two agents could not work on them side by side. */
export function doPartsOverlap(first: Part, second: Part, blocks: Identified[]): boolean {
  if (first.part === 'page' || second.part === 'page') {
    return true;
  }

  const [cells, others] = [first, second].map(({ part }) => cellsOf(nameOfPart(part, 'range:') ?? ''));
  if (cells && others) {
    return doCellsMeet(cells, others);
  }

  if (first.blockId === NO_BLOCK || second.blockId === NO_BLOCK) {
    return isSamePart(first.part, second.part);
  }

  const covered = new Set(extentOf(blocks, first.blockId).map((block) => block.id));

  return extentOf(blocks, second.blockId).some((block) => covered.has(block.id));
}
