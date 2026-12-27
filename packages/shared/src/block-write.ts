/** Changes to a document's blocks, named by block ID: what the editor saves and what an agent's block tool sends. */

/** A block as the store keeps it: a Markdown fragment, and whether the next block follows with no blank line. */
export interface TextBlock {
  id: string;
  text: string;
  tight: boolean;
}

/** One change to a document's blocks. `after` is the block to go below, or null for the top. */
export type BlockWrite =
  | { kind: 'insert'; id?: string; after: string | null; text: string; tight?: boolean }
  | { kind: 'update'; id: string; text: string; tight?: boolean }
  | { kind: 'delete'; id: string }
  | { kind: 'move'; id: string; after: string | null };

/** One step of turning a list of blocks with IDs into another. */
export type Step<Item> =
  | { kind: 'insert'; id: string; after: string | null; item: Item }
  | { kind: 'update'; id: string; item: Item }
  | { kind: 'delete'; id: string }
  | { kind: 'move'; id: string; after: string | null };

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
 * The steps that turn `before` into `after`, one per block, matched by ID. Applied in order, each names the block it goes after as it
 * stands once the earlier steps are done. `differs` says whether a block that stays has changed.
 */
export function diffById<Item extends { id?: string }>(before: Item[], after: Item[], differs: (old: Item, now: Item) => boolean): Step<Item>[] {
  const steps: Step<Item>[] = [];
  const beforeById = new Map(before.map((item) => [item.id ?? '', item]));
  const afterIds = new Set(after.map((item) => item.id ?? ''));
  for (const item of before) {
    if (!afterIds.has(item.id ?? '')) {
      steps.push({ kind: 'delete', id: item.id ?? '' });
    }
  }

  // Of the blocks that stay, the ones that keep their order are left where they are.
  const orderBefore = new Map(before.filter((item) => afterIds.has(item.id ?? '')).map((item, i) => [item.id ?? '', i]));
  const stays = longestRisingRun(after.filter((item) => orderBefore.has(item.id ?? '')).map((item) => orderBefore.get(item.id ?? '') ?? 0));
  let rank = 0;
  let previousId: string | null = null;
  for (const item of after) {
    const id = item.id ?? '';
    const old = beforeById.get(id);
    if (!old) {
      steps.push({ kind: 'insert', id, after: previousId, item });
    } else {
      if (!stays.has(rank)) {
        steps.push({ kind: 'move', id, after: previousId });
      }

      if (differs(old, item)) {
        steps.push({ kind: 'update', id, item });
      }

      rank++;
    }

    previousId = id;
  }

  return steps;
}

/**
 * A block's text with the spellings the editor changes on its own taken out, so a block the user did not touch is not sent back: the
 * marker of a bullet, and runs of spaces. Everything else counts, a number of a list item and a single space included.
 */
const spelled = (text: string): string =>
  text
    .replace(/^(\s*)[*+-](?=\s)/gm, '$1-')
    .replace(/[ \t]+/g, ' ')
    .trim();

/** What to send to the store to turn the blocks it has into `after`. */
export function diffTextBlocks(before: TextBlock[], after: TextBlock[]): BlockWrite[] {
  return diffById(before, after, (old, now) => spelled(old.text) !== spelled(now.text) || old.tight !== now.tight).map((step): BlockWrite => {
    if (step.kind === 'insert') {
      return { kind: 'insert', id: step.id, after: step.after, text: step.item.text, tight: step.item.tight };
    }

    if (step.kind === 'update') {
      return { kind: 'update', id: step.id, text: step.item.text, tight: step.item.tight };
    }

    return step;
  });
}
