/**
 * Changes to a transcript's blocks that several events share. Each one edits the state it is given.
 *
 * The state given to a handler has its own `blocks` array, but the blocks in it are still the previous state's. A handler that
 * changes a block takes it with `editBlock` (or `editLast`, `editFirst`), which puts a copy in its place. Blocks nothing changes
 * stay the same objects, so the screen can tell they need no new drawing, and a token costs one copy, not one per block.
 */
import type { Attachment } from './attachments';
import type { AskAnswer, AskQuestion, ChecksResult, FinishedWork, TurnChanges } from './events';
import type { Queue } from './queue';

export type Todo = { content: string; status: 'pending' | 'in_progress' | 'completed' };
export type Request = { call: { id: string; name: string; args: Record<string, unknown> }; allowed: string[]; description?: string };

export type Block =
  /** `replyTo`: the expert(s) this message was sent to alone. */
  | { id: number; kind: 'user'; text: string; attachments?: Attachment[]; at?: number; replyTo?: string }
  | { id: number; kind: 'model_change'; from: string; to: string }
  | { id: number; kind: 'build_fallback'; model: string; fallback: string }
  | {
      id: number;
      kind: 'text';
      text: string;
      streaming: boolean;
      at?: number;
      /** Written while a feature's session was on: the feature may draw the persona's words as its own. */ inFeature?: string;
    }
  /** What a feature saved in the chat (see `FeatureEvent`); the feature draws it. */
  | { id: number; kind: 'feature'; feature: string; name: string; body: Record<string, unknown>; say?: string }
  | {
      id: number;
      kind: 'tool';
      callId: string;
      name: string;
      args: Record<string, unknown>;
      /** `stopped`: it was cut off when the run stopped, which is not a failure of its own. */
      state: 'running' | 'done' | 'error' | 'waiting' | 'stopped';
      startedAt?: number;
      endedAt?: number;
      /** When it waited for the user's approval, which is not time it worked. */
      wait?: { from: number; to?: number };
      output?: string;
      image?: string;
      sub: boolean;
    }
  /** `isCurrent`: written by the run under way, which keeps it at the end of the conversation. */
  | { id: number; kind: 'plan'; todos: Todo[]; isCurrent?: boolean }
  | { id: number; kind: 'approval'; requests: Request[]; status: 'pending' | 'approved' | 'rejected' | 'edited' }
  | { id: number; kind: 'ask'; callId: string; questions: AskQuestion[]; answers?: AskAnswer[] | null; status: 'pending' | 'answered' | 'skipped' }
  | { id: number; kind: 'thought'; text: string; streaming: boolean; startedAt: number; ms?: number }
  | { id: number; kind: 'chat_view'; feature: string; payload: string }
  | { id: number; kind: 'compacted'; summary?: string; streaming?: boolean; startedAt?: number }
  | ({ id: number; kind: 'changes' } & TurnChanges)
  | { id: number; kind: 'wake'; finished: FinishedWork[] }
  | { id: number; kind: 'notice'; message: string }
  | { id: number; kind: 'error'; message: string };

export type Status = 'idle' | 'running' | 'approval' | 'stopped' | 'error';

export interface TState {
  /** Tokens sent on the latest model call, against the model's window. */
  usage?: { input: number; limit: number };
  /** Messages typed while the agent was busy, sent one by one as runs end. Kept by the main process. */
  queue?: Queue;
  /** A summary of the conversation is being written. */
  compacting?: boolean;
  /** When the current compaction started (ms). */
  compactingAt?: number;
  /** When the current run started (ms). */
  runStartedAt?: number;
  /** The last run was cut off by the machine under it, not stopped by the user: it can be resumed. */
  isLost?: boolean;
  blocks: Block[];
  status: Status;
  seq: number;
  /** The feature whose session is on: the persona's text is part of it. */
  inFeature?: string;
  /** In a sub-agent's trace: the "provider:model" it runs on. Traces from before this was recorded have none. */
  model?: string;
  /** What each sub-agent did, keyed by the id of the `task` tool call that delegated the work. Read-only traces. */
  /** In a sub-agent's trace: how the checks on its edits went. */
  checks?: ChecksResult;
  subs?: Record<string, TState>;
}

export const emptyState = (): TState => ({ blocks: [], status: 'idle', seq: 0 });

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
