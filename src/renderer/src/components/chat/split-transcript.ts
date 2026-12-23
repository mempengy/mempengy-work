import { isGroupable, type GroupItem } from '../../groups';
import { isPlanApproval, type Block, type Status } from '../../../../shared/transcript';

/**
 * What the conversation draws where, so that the layout itself has no conditions: the messages, then the to-do list of the run
 * under way, then any live card, then the tail.
 */

export type TodoBlock = Extract<Block, { kind: 'plan' }>;
export type DecisionBlock = Extract<Block, { kind: 'approval' | 'ask' }>;

/** The very last line: what the run is doing, or what it is waiting for. */
export type Tail =
  /** The thoughts and tool calls under way, which can be opened. */
  | { kind: 'activity'; items: GroupItem[] }
  /** At work with nothing to open: thinking, or writing a reply. */
  | { kind: 'status' }
  /** A card the run waits on, which is answered in the conversation. */
  | { kind: 'decision'; block: DecisionBlock }
  | null;

export interface SplitTranscript {
  history: Block[];
  todos?: TodoBlock;
  tail: Tail;
}

const isApproved = (block: Block) => block.kind === 'approval' && block.status === 'approved';

const isAwaited = (block: Block): block is DecisionBlock =>
  (block.kind === 'approval' && block.status === 'pending') || (block.kind === 'ask' && block.status === 'pending' && isPlanApproval(block));

/** Takes the thoughts and calls off the end, past the approved cards that draw nothing. */
function splitActivity(blocks: Block[]): Pick<SplitTranscript, 'history' | 'tail'> {
  let start = blocks.length;
  while (start > 0 && (isGroupable(blocks[start - 1]) || isApproved(blocks[start - 1]))) {
    start--;
  }

  const items = blocks.slice(start).filter(isGroupable);

  return items.length ? { history: blocks.slice(0, start), tail: { kind: 'activity', items } } : { history: blocks, tail: { kind: 'status' } };
}

function splitDecision(blocks: Block[]): Pick<SplitTranscript, 'history' | 'tail'> {
  const block = [...blocks].reverse().find(isAwaited);

  return block ? { history: blocks.filter((other) => other !== block), tail: { kind: 'decision', block } } : { history: blocks, tail: null };
}

/** `hasOwnStatus`: something in the chat shows who is working itself, so there is no tail while it runs. */
export function splitTranscript(blocks: Block[], status: Status, hasOwnStatus = false): SplitTranscript {
  if (status !== 'running' && status !== 'approval') {
    return { history: blocks, tail: null };
  }

  const todos = blocks.find((block): block is TodoBlock => block.kind === 'plan' && !!block.isCurrent);
  const rest = todos ? blocks.filter((block) => block !== todos) : blocks;
  if (status === 'approval') {
    return { todos, ...splitDecision(rest) };
  }

  return hasOwnStatus ? { history: rest, todos, tail: null } : { todos, ...splitActivity(rest) };
}
