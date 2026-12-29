/**
 * What the parts of an artifact are called, and what a claim on one keeps others from doing. A claim on a document section covers the
 * section under that heading, its subsections included (and every section so headed); a claim on the page covers everything.
 */
import { findSections, headings, normalizeHeading } from '@mempengy/shared/outline';
import { excerptOf, extentOf, headingOf, NO_BLOCK, type Identified } from '@mempengy/shared/block-ids';
import { loose, splitBlocks } from '@mempengy/shared/block-merge';
import type { Artifact } from '@mempengy/shared/ipc';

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

/** Whether two spellings name the same part. */
export const isSamePart = (first: string, second: string): boolean => normalizeHeading(first) === normalizeHeading(second);

/** The parts an artifact has, in words, for a claim that names none of them. */
function describeParts(artifact: Claimable): string {
  return rulesOf(artifact.kind).describe(artifact);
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

export const placeless = (name: string): Named => ({ part: name, blockIds: [NO_BLOCK] });

/** What each kind of artifact calls its parts. Typed by kind, so a new kind cannot be added without saying what its parts are. */
export interface PartRules {
  /** The parts, in words, for a claim that names none of them. */
  describe: (artifact: Claimable) => string;
  /** The part a claim names (never `page`, which every kind has), or null. */
  find: (part: string, artifact: Claimable, blocks: Identified[]) => Named | null;
  /** The parts a rewrite changed. */
  changed: (before: string, after: string, blocks: Identified[]) => Written[];
  /** What to add to the message when a part is not found. */
  hint?: string;
  /** Whether a rewrite changes a claimed part this kind names, or undefined when the part is not of this kind. */
  changesPart?: (part: string, before: string, after: string) => boolean | undefined;
  /** Whether two parts of this kind cover some of the same thing, or undefined when they are not parts of this kind. */
  overlaps?: (first: string, second: string) => boolean | undefined;
}

export const PAGE_ONLY: Written[] = [{ part: 'page', blockId: NO_BLOCK }];

/** The rules of the kinds a feature adds, given when the feature starts. */
// oxlint-disable-next-line user-scopes/no-module-state -- a registry of code that features bring, no user's data.
const featureRules = new Map<string, PartRules>();

export const registerPartRules = (kind: string, rules: PartRules): void => void featureRules.set(kind, rules);

/** What a kind's parts are called. A kind with no rules of its own has only its page. */
const rulesOf = (kind: Artifact['kind']): PartRules => CORE_RULES[kind as 'doc'] ?? featureRules.get(kind) ?? PAGE_RULES;

const PAGE_RULES: PartRules = { describe: () => 'page', find: () => null, changed: () => PAGE_ONLY };

const CORE_RULES: Record<'doc', PartRules> = {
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
  }
};

function findPart(part: string, artifact: Claimable, blocks: Identified[]): Named | null {
  if (part.toLowerCase() === 'page') {
    return placeless('page');
  }

  return rulesOf(artifact.kind).find(part, artifact, blocks);
}

/** The parts a claim means, spelled as they are kept. Throws, saying what there is, when the artifact has no such part. */
export function resolvePart(raw: string, artifact: Claimable, blocks: Identified[] = []): Named {
  const found = findPart(raw.trim(), artifact, blocks);
  if (!found) {
    const repeated = rulesOf(artifact.kind).hint ?? '';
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

/** Whether a rewrite of an artifact's text from `before` to `after` changes the claimed part. */
export function changesPart(part: string, before: string, after: string): boolean {
  if (before === after) {
    return false;
  }

  const heading = headingOfPart(part);
  if (heading !== null) {
    return sectionsText(before, heading) !== sectionsText(after, heading);
  }

  for (const rules of featureRules.values()) {
    const changed = rules.changesPart?.(part, before, after);
    if (changed !== undefined) {
      return changed;
    }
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

  return rulesOf(kind).changed(before, after, blocks);
}

/** Whether two parts of one artifact cover some of the same thing, so that two agents could not work on them side by side. */
export function doPartsOverlap(first: Part, second: Part, blocks: Identified[]): boolean {
  if (first.part === 'page' || second.part === 'page') {
    return true;
  }

  for (const rules of featureRules.values()) {
    const overlap = rules.overlaps?.(first.part, second.part);
    if (overlap !== undefined) {
      return overlap;
    }
  }

  if (first.blockId === NO_BLOCK || second.blockId === NO_BLOCK) {
    return isSamePart(first.part, second.part);
  }

  const covered = new Set(extentOf(blocks, first.blockId).map((block) => block.id));

  return extentOf(blocks, second.blockId).some((block) => covered.has(block.id));
}
