import { Plugin, PluginKey, type EditorState, type Transaction } from 'prosemirror-state';
import type { Node as ProseMirrorNode } from 'prosemirror-model';
import type { Claim } from '../../chat-slots';

export interface LockedRange {
  from: number;
  to: number;
  claim: Claim;
}

interface TopLevelBlock {
  id: string;
  from: number;
  to: number;
  contentType: string;
  text: string;
}

export const claimLockKey = new PluginKey('claimLock');

let programmaticEditDepth = 0;

/** Runs a synchronous programmatic editor update (such as an agent sync) without being blocked by active claim locks. */
export function withoutClaimLock<Result>(run: () => Result): Result {
  programmaticEditDepth += 1;
  try {
    return run();
  } finally {
    programmaticEditDepth -= 1;
  }
}

export const isProgrammaticEdit = (): boolean => programmaticEditDepth > 0;

const normalizeHeading = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();
const squashText = (text: string): string => text.replace(/[\s|]/g, '').toLowerCase();

/** Collects the top-level BlockNote `blockContainer` nodes in document order. */
function collectTopLevelBlocks(doc: ProseMirrorNode): TopLevelBlock[] {
  const rootGroup = doc.firstChild;
  if (!rootGroup || rootGroup.type.name !== 'blockGroup') {
    return [];
  }

  const blocks: TopLevelBlock[] = [];
  let offset = 1; // inside root blockGroup
  rootGroup.forEach((node) => {
    const from = offset;
    const to = offset + node.nodeSize;
    offset = to;
    if (node.type.name !== 'blockContainer') {
      return;
    }

    const contentNode = node.firstChild;
    blocks.push({
      id: String(node.attrs.id ?? ''),
      from,
      to,
      contentType: contentNode?.type.name ?? '',
      text: contentNode?.textContent ?? ''
    });
  });

  return blocks;
}

function findHeadingBlockIndex(blocks: readonly TopLevelBlock[], claim: Claim): number {
  if (claim.blockId) {
    const byId = blocks.findIndex((block) => block.id === claim.blockId);
    if (byId >= 0) {
      return byId;
    }
  }

  const wanted = normalizeHeading(claim.part.slice('heading:'.length));

  return blocks.findIndex((block) => block.contentType === 'heading' && normalizeHeading(block.text) === wanted);
}

function findParagraphBlock(blocks: readonly TopLevelBlock[], claim: Claim): TopLevelBlock | undefined {
  if (claim.blockId) {
    const byId = blocks.find((block) => block.id === claim.blockId);
    if (byId) {
      return byId;
    }
  }

  const excerpt = squashText(claim.part.slice('block:'.length));

  return blocks.find((block) => block.contentType !== 'heading' && squashText(block.text).startsWith(excerpt));
}

/** Resolves active claims to their locked ProseMirror position ranges in `doc`. */
export function findLockedRanges(doc: ProseMirrorNode, claims: readonly Claim[]): LockedRange[] {
  if (!claims.length) {
    return [];
  }

  const pageClaim = claims.find((claim) => claim.part === 'page');
  if (pageClaim) {
    return [{ from: 0, to: doc.content.size, claim: pageClaim }];
  }

  const blocks = collectTopLevelBlocks(doc);
  if (!blocks.length) {
    return [];
  }

  const ranges: LockedRange[] = [];
  for (const claim of claims) {
    if (claim.part.startsWith('block:')) {
      const target = findParagraphBlock(blocks, claim);
      if (target) {
        ranges.push({ from: target.from, to: target.to, claim });
      }

      continue;
    }

    if (!claim.part.startsWith('heading:')) {
      continue;
    }

    const startIndex = findHeadingBlockIndex(blocks, claim);
    if (startIndex < 0) {
      continue;
    }

    let endIndex = blocks.length - 1;
    for (let i = startIndex + 1; i < blocks.length; i += 1) {
      if (blocks[i].contentType === 'heading') {
        endIndex = i - 1;
        break;
      }
    }

    ranges.push({ from: blocks[startIndex].from, to: blocks[endIndex].to, claim });
  }

  return ranges;
}

/** Returns the IDs of all top-level blocks currently covered by an active claim. */
export function findLockedBlockIds(doc: ProseMirrorNode, claims: readonly Claim[]): Set<string> {
  const lockedIds = new Set<string>();
  const ranges = findLockedRanges(doc, claims);
  if (!ranges.length) {
    return lockedIds;
  }

  for (const block of collectTopLevelBlocks(doc)) {
    const isCovered = ranges.some((range) => block.from < range.to && block.to > range.from);
    if (isCovered && block.id) {
      lockedIds.add(block.id);
    }
  }

  return lockedIds;
}

function doesEditOverlapRange(start: number, end: number, range: LockedRange): boolean {
  if (start === end) {
    return start > range.from && start < range.to;
  }

  return start < range.to && end > range.from;
}

/** Returns the first active claim that `tr` would mutate, or null if the transaction is allowed. */
export function findBlockedClaim(tr: Transaction, state: EditorState, claims: readonly Claim[]): Claim | null {
  if (!tr.docChanged || isProgrammaticEdit() || !claims.length) {
    return null;
  }

  const pageClaim = claims.find((claim) => claim.part === 'page');
  if (pageClaim) {
    return pageClaim;
  }

  const lockedRanges = findLockedRanges(state.doc, claims);
  if (!lockedRanges.length) {
    return null;
  }

  for (let i = 0; i < tr.steps.length; i += 1) {
    const stepMap = tr.steps[i].getMap();
    const toOriginal = tr.mapping.slice(0, i).invert();
    let blockedClaim: Claim | null = null;

    stepMap.forEach((oldStart, oldEnd) => {
      if (blockedClaim) {
        return;
      }

      const origStart = oldStart === oldEnd ? toOriginal.map(oldStart) : toOriginal.map(oldStart, -1);
      const origEnd = oldStart === oldEnd ? origStart : toOriginal.map(oldEnd, 1);

      for (const range of lockedRanges) {
        if (doesEditOverlapRange(origStart, origEnd, range)) {
          blockedClaim = range.claim;

          return;
        }
      }
    });

    if (blockedClaim) {
      return blockedClaim;
    }
  }

  return null;
}

/** ProseMirror plugin that rejects user edits touching any block currently claimed by an agent. */
export function createClaimLockPlugin(getClaims: () => readonly Claim[], onBlocked?: (claim: Claim) => void): Plugin {
  return new Plugin({
    key: claimLockKey,
    filterTransaction(tr, state) {
      const blockedClaim = findBlockedClaim(tr, state, getClaims());
      if (blockedClaim) {
        onBlocked?.(blockedClaim);

        return false;
      }

      return true;
    }
  });
}
