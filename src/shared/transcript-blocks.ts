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

export const haltRunning = (state: TState, at: number) => {
  for (const block of state.blocks) {
    if (block.kind === 'tool' && (block.state === 'running' || block.state === 'waiting')) {
      block.state = 'error';
    } else if (block.kind === 'text' || block.kind === 'compacted') {
      block.streaming = false;
    } else if (block.kind === 'thought' && block.streaming) {
      block.streaming = false;
      block.ms = at - block.startedAt;
    }
  }

  eachSub(state, (sub) => {
    const copy: TState = { ...sub, blocks: sub.blocks.map((block) => ({ ...block }) as Block) };
    haltRunning(copy, at);

    return copy;
  });
};
