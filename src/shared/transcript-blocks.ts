/** Changes to a transcript's blocks that several events share. Each one edits the state it is given. */
import type { Block, TState } from './transcript';

/** Apply a change to every sub-agent transcript (a tool waiting for approval can be inside one). */
export const eachSub = (state: TState, apply: (sub: TState) => TState) => {
  if (!state.subs) {
    return;
  }

  state.subs = Object.fromEntries(Object.entries(state.subs).map(([key, sub]) => [key, apply(sub)]));
};

export const closeText = (state: TState, at: number) => {
  const last = state.blocks[state.blocks.length - 1];
  if (last?.kind === 'text' || last?.kind === 'compacted') {
    last.streaming = false;
  }

  if (last?.kind === 'thought' && last.streaming) {
    last.streaming = false;
    last.ms = at - last.startedAt;
  }
};

/** Ends whatever is under way. `toolState` is what a call that was cut off reads as. */
export const haltRunning = (state: TState, at: number, toolState: 'error' | 'stopped') => {
  for (const block of state.blocks) {
    if (block.kind === 'tool' && (block.state === 'running' || block.state === 'waiting')) {
      block.state = toolState;
      block.endedAt = at;
    } else if (block.kind === 'text' || block.kind === 'compacted') {
      block.streaming = false;
    } else if (block.kind === 'thought' && block.streaming) {
      block.streaming = false;
      block.ms = at - block.startedAt;
    }
  }

  eachSub(state, (sub) => {
    const copy: TState = { ...sub, blocks: sub.blocks.map((block) => ({ ...block }) as Block) };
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
