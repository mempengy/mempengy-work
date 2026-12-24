/** The operations that turn the editor's top-level blocks from one state into another, named by block ID. */
import type { DocBlock } from './markdown';

export type BlockOperation =
  | { kind: 'insert'; id: string; after: string | null; block: DocBlock }
  | { kind: 'update'; id: string; block: DocBlock }
  | { kind: 'delete'; id: string }
  | { kind: 'move'; id: string; after: string | null };

const signatureOf = (block: DocBlock): string => JSON.stringify([block.type, block.props, block.content, (block.children ?? []).map(signatureOf)]);

/** The indexes of a longest run that rises, so the blocks on it keep their places and the rest are the ones that moved. */
function longestRisingRun(values: number[]): Set<number> {
  const tails: number[] = []; // index into values of the smallest tail of a run of each length
  const previous: number[] = [];
  for (let i = 0; i < values.length; i++) {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[tails[middle]] < values[i]) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    previous[i] = low ? tails[low - 1] : -1;
    tails[low] = i;
  }

  const run = new Set<number>();
  for (let at = tails.length ? tails[tails.length - 1] : -1; at >= 0; at = previous[at]) {
    run.add(at);
  }

  return run;
}

/**
 * What changed between two states of a document, one operation per top-level block. A change inside a nested block is an update of the
 * top-level block that holds it, and a block moved under another is a delete (or move) of the top-level one and an update of its new parent.
 * Operations apply in order: each names the block it goes after as it stands once the earlier ones are done.
 */
export function diffOperations(before: DocBlock[], after: DocBlock[]): BlockOperation[] {
  const operations: BlockOperation[] = [];
  const beforeById = new Map(before.map((block) => [block.id ?? '', block]));
  const afterIds = new Set(after.map((block) => block.id ?? ''));

  for (const block of before) {
    if (!afterIds.has(block.id ?? '')) {
      operations.push({ kind: 'delete', id: block.id ?? '' });
    }
  }

  // Of the blocks that stay, the ones that keep their order are left where they are.
  const kept = before.filter((block) => afterIds.has(block.id ?? '')).map((block) => block.id ?? '');
  const orderBefore = new Map(kept.map((id, i) => [id, i]));
  const stays = longestRisingRun(after.filter((block) => orderBefore.has(block.id ?? '')).map((block) => orderBefore.get(block.id ?? '') ?? 0));
  let rank = 0;
  let previousId: string | null = null;
  for (const block of after) {
    const id = block.id ?? '';
    const old = beforeById.get(id);
    if (!old) {
      operations.push({ kind: 'insert', id, after: previousId, block });
    } else {
      if (!stays.has(rank)) {
        operations.push({ kind: 'move', id, after: previousId });
      }

      if (signatureOf(old) !== signatureOf(block)) {
        operations.push({ kind: 'update', id, block });
      }

      rank++;
    }

    previousId = id;
  }

  return operations;
}
