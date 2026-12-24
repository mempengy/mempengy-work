/**
 * Changes to a transcript's blocks that several events share. Each one edits the state it is given.
 *
 * The state given to a handler has its own `blocks` array, but the blocks in it are still the previous state's. A handler that
 * changes a block takes it with `editBlock` (or `editLast`, `editFirst`), which puts a copy in its place. Blocks nothing changes
 * stay the same objects, so the screen can tell they need no new drawing, and a token costs one copy, not one per block.
 */
import type { Block, Todo, TState } from './transcript';

/** The block at `index`, copied into `state` so it can be changed without changing the previous state. */
export function editBlock(state: TState, index: number): Block | undefined {
  const block = state.blocks[index];
  if (!block) {
    return undefined;
  }

  const copy = { ...block } as Block;
  state.blocks[index] = copy;

  return copy;
}

/** The last block, copied so it can be changed. */
export const editLast = (state: TState): Block | undefined => editBlock(state, state.blocks.length - 1);

/** The first block that matches, copied so it can be changed. */
export function editFirst(state: TState, isMatch: (block: Block) => boolean): Block | undefined {
  const index = state.blocks.findIndex(isMatch);

  return index < 0 ? undefined : editBlock(state, index);
}

/** Where the last block that matches is, or -1. */
export function lastIndexWhere(state: TState, isMatch: (block: Block) => boolean): number {
  for (let i = state.blocks.length - 1; i >= 0; i--) {
    if (isMatch(state.blocks[i])) {
      return i;
    }
  }

  return -1;
}

/** The last block that matches, copied so it can be changed. */
export function editLastWhere(state: TState, isMatch: (block: Block) => boolean): Block | undefined {
  const index = lastIndexWhere(state, isMatch);

  return index < 0 ? undefined : editBlock(state, index);
}

/** A copy of a transcript whose blocks a handler can edit through `editBlock`. */
export const copyForEdit = (state: TState): TState => ({ ...state, blocks: [...state.blocks] });

/** Apply a change to every sub-agent transcript (a tool waiting for approval can be inside one). */
export const eachSub = (state: TState, apply: (sub: TState) => TState) => {
  if (!state.subs) {
    return;
  }

  state.subs = Object.fromEntries(Object.entries(state.subs).map(([key, sub]) => [key, apply(sub)]));
};

export const closeText = (state: TState, at: number) => {
  const current = state.blocks[state.blocks.length - 1];
  if ((current?.kind === 'text' || current?.kind === 'compacted') && current.streaming !== false) {
    const last = editLast(state) as typeof current;
    last.streaming = false;
  }

  if (current?.kind === 'thought' && current.streaming) {
    const last = editLast(state) as typeof current;
    last.streaming = false;
    last.ms = at - last.startedAt;
  }
};

/** Ends whatever is under way. `toolState` is what a call that was cut off reads as. */
export const haltRunning = (state: TState, at: number, toolState: 'error' | 'stopped') => {
  for (let i = 0; i < state.blocks.length; i++) {
    const current = state.blocks[i];
    if (current.kind === 'tool' && (current.state === 'running' || current.state === 'waiting')) {
      const block = editBlock(state, i) as typeof current;
      block.state = toolState;
      block.endedAt = at;
    } else if ((current.kind === 'text' || current.kind === 'compacted') && current.streaming !== false) {
      const block = editBlock(state, i) as typeof current;
      block.streaming = false;
    } else if (current.kind === 'thought' && current.streaming) {
      const block = editBlock(state, i) as typeof current;
      block.streaming = false;
      block.ms = at - block.startedAt;
    }
  }

  eachSub(state, (sub) => {
    const copy = copyForEdit(sub);
    haltRunning(copy, at, toolState);

    return copy;
  });
};

export const addBlockId = (state: TState) => ++state.seq;

/** A line across the transcript, after whatever text was being written. */
export function addDivider(
  state: TState,
  at: number,
  divider: { kind: 'model_change'; from: string; to: string } | { kind: 'build_fallback'; model: string; fallback: string }
) {
  closeText(state, at);
  state.blocks.push({ id: addBlockId(state), ...divider });
}

/** A finished list is a record. Only the same list, perhaps with more on it, carries it on; anything else starts a new one. */
export function isNewList(previous: Todo[], next: Todo[]): boolean {
  const isFinished = previous.every((todo) => todo.status === 'completed');

  return isFinished && !previous.every((todo) => next.some((other) => other.content === todo.content));
}

/** Leaves the to-do list at the end of the turn that wrote it, not where it was first written. */
export function settleTodos(state: TState) {
  const i = state.blocks.findIndex((block) => block.kind === 'plan' && block.isCurrent);
  const plan = state.blocks[i];
  if (plan?.kind === 'plan') {
    state.blocks.splice(i, 1);
    state.blocks.push({ ...plan, isCurrent: false });
  }
}
