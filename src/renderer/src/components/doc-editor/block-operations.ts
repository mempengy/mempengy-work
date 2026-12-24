/** The operations that turn the editor's top-level blocks from one state into another, named by block ID. */
import { diffById } from '../../../../shared/block-write';
import type { DocBlock } from './markdown';

export type BlockOperation =
  | { kind: 'insert'; id: string; after: string | null; block: DocBlock }
  | { kind: 'update'; id: string; block: DocBlock }
  | { kind: 'delete'; id: string }
  | { kind: 'move'; id: string; after: string | null };

const signatureOf = (block: DocBlock): string => JSON.stringify([block.type, block.props, block.content, (block.children ?? []).map(signatureOf)]);

/**
 * What changed between two states of a document, one operation per top-level block. A change inside a nested block is an update of the
 * top-level block that holds it, and a block moved under another is a delete (or move) of the top-level one and an update of its new parent.
 * Operations apply in order: each names the block it goes after as it stands once the earlier ones are done.
 */
export function diffOperations(before: DocBlock[], after: DocBlock[]): BlockOperation[] {
  return diffById(before, after, (old, now) => signatureOf(old) !== signatureOf(now)).map((step): BlockOperation => {
    if (step.kind === 'insert') {
      return { kind: 'insert', id: step.id, after: step.after, block: step.item };
    }

    if (step.kind === 'update') {
      return { kind: 'update', id: step.id, block: step.item };
    }

    return step;
  });
}
