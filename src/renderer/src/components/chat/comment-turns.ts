import { askedComment } from '../../../../shared/comment-asks';
import type { Block } from '../../../../shared/transcript';

/** What the agent says and does along the way to an answer that lives in a comment thread. Cards that need the user stay. */
const QUIET = new Set<Block['kind']>(['text', 'thought', 'tool']);

const isAsk = (block: Block | undefined) => block?.kind === 'user' && askedComment(block.text) !== null;

/** The conversation without the work of the turns that answer comments, and whether the latest turn is one. */
export function quietCommentTurns(blocks: Block[]): { blocks: Block[]; isAnsweringComment: boolean } {
  let isQuiet = false;
  const shown = blocks.filter((block) => {
    if (block.kind === 'user' || block.kind === 'wake') {
      isQuiet = isAsk(block);

      return true;
    }

    return !isQuiet || !QUIET.has(block.kind);
  });

  return { blocks: shown, isAnsweringComment: isQuiet };
}
