import type { HuddleQuote } from './huddle/events';
import { manifests } from '../../contrib/shared';
import type { Attachment } from './attachments';
import type { AskAnswer, AskQuestion, AgentEvent, Decision, FinishedWork, TurnChanges, ChecksResult } from './events';
import type { Queue } from './queue';
import type { Shown } from './shown';
import type { ThreadItem } from './ipc';
import type { Actor } from './actor';
import { closeText, eachSub } from './transcript-blocks';
import { applyOwnEvent } from './transcript-events';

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
      /** Written during a huddle: the persona's words get its name and avatar. */ inHuddle?: boolean;
    }
  | { id: number; kind: 'huddle_post'; from: Actor; name: string; text: string; mentions: string[]; messageId?: number; quote?: HuddleQuote; answers?: number }
  | { id: number; kind: 'huddle_roster'; change: 'joined' | 'left'; name: string }
  | { id: number; kind: 'huddle_stopped'; names: string[] }
  | { id: number; kind: 'huddle_marker'; at: 'start' | 'end'; huddleId: string; goal?: string; title?: string; ts?: number }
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
  | { id: number; kind: 'a2ui'; surface: string }
  | { id: number; kind: 'show'; shown: Shown }
  | { id: number; kind: 'compacted'; summary?: string; streaming?: boolean; startedAt?: number }
  | ({ id: number; kind: 'changes' } & TurnChanges)
  | { id: number; kind: 'wake'; finished: FinishedWork[] }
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
  blocks: Block[];
  status: Status;
  seq: number;
  /** A huddle started and has not ended yet: the persona's text is part of it. */
  inHuddle?: boolean;
  /** In a sub-agent's trace: the "provider:model" it runs on. Traces from before this was recorded have none. */
  model?: string;
  /** What each sub-agent did, keyed by the id of the `task` tool call that delegated the work. Read-only traces. */
  /** In a sub-agent's trace: how the checks on its edits went. */
  checks?: ChecksResult;
  subs?: Record<string, TState>;
}

export const emptyState = (): TState => ({ blocks: [], status: 'idle', seq: 0 });

/** Tools that stay standalone on their own row instead of folding into an activity group. */
export const STANDALONE_TOOLS = new Set([
  'task',
  'artifact_create',
  // Carries the button to sign in with.
  'connector_add',
  ...manifests.flatMap((manifest) => Object.entries(manifest.tools ?? {}).flatMap(([name, tool]) => (tool.view ? [name] : [])))
]);

/** Whether the standalone ThinkingRow should appear: before the turn emits any block, right after a finished AI message or standalone tool while running, or while compacting before its summary streams. */
export function shouldShowInitialThinking(state: TState): boolean {
  if (state.status !== 'running') {
    return false;
  }

  const visible = state.blocks.filter((block) => !(block.kind === 'approval' && block.status === 'approved'));
  const last = visible[visible.length - 1];
  if (state.compacting) {
    return !(last?.kind === 'compacted' && last.streaming);
  }

  if (!last || last.kind === 'user') {
    return true;
  }

  if (last.kind === 'text') {
    return !last.streaming;
  }

  if (last.kind === 'thought') {
    return false;
  }

  if (last.kind === 'tool') {
    if (last.state === 'running' || last.state === 'waiting') {
      return false;
    }

    return STANDALONE_TOOLS.has(last.name);
  }

  return !(last.kind === 'compacted' && last.streaming);
}

/** Timestamp of the latest user message in the transcript, used to anchor the turn's elapsed thinking timer. */
export function lastUserAt(state: TState): number | undefined {
  for (let i = state.blocks.length - 1; i >= 0; i--) {
    const block = state.blocks[i];
    if (block.kind === 'user') {
      return block.at;
    }
  }

  return undefined;
}

/** Timestamp that anchors the WorkingRow elapsed timer: the current compaction start, current run start, or latest user message. */
export function thinkingStartedAt(state: TState): number | undefined {
  if (state.compacting && state.compactingAt !== undefined) {
    return state.compactingAt;
  }

  return state.runStartedAt ?? lastUserAt(state);
}

/** The delegation a sub-agent event belongs to. Old saved events have no `task`: they go to the newest delegation still running. */
function delegationOf(state: TState, ev: { task?: string }): string | undefined {
  if (ev.task) {
    return ev.task;
  }

  const task = [...state.blocks]
    .reverse()
    .find((block) => block.kind === 'tool' && block.name === 'task' && (block.state === 'running' || block.state === 'waiting'));

  return task?.kind === 'tool' ? task.callId : undefined;
}

/** Events that can come from a sub-agent, and then belong to its own transcript. */
const SUB_AGENT_EVENTS = new Set<AgentEvent['type']>([
  'token',
  'thought',
  'thought_end',
  'tool_start',
  'tool_end',
  'todos',
  'a2ui',
  'show',
  'summary_token',
  'compacted'
]);

/**
 * Pure reducer: a transcript is just a fold over persisted items followed by live events.
 * `at` is when the event happened (ms). It is a parameter so the same events always fold to the same state, wherever they are folded.
 */
export function applyEvent(prev: TState, ev: AgentEvent, at: number = Date.now()): TState {
  // A sub-agent's work is kept in its own transcript, shown on demand, not in the conversation.
  if (SUB_AGENT_EVENTS.has(ev.type) && 'ns' in ev && ev.ns?.length) {
    const key = delegationOf(prev, ev);
    if (!key) {
      return prev;
    }

    const inner = prev.subs?.[key] ?? emptyState();

    return { ...prev, subs: { ...prev.subs, [key]: applyEvent(inner, { ...ev, ns: [], task: undefined } as AgentEvent, at) } };
  }

  const state: TState = { ...prev, blocks: prev.blocks.map((block) => ({ ...block }) as Block) };
  applyOwnEvent(state, ev, at);

  return state;
}

/** A user message. It starts a run, so the chat reads as running, unless it is `quiet`: a message to huddle experts, which no run of this chat follows. */
// oxlint-disable-next-line max-params -- exported signature used by the main process
export function applyUser(prev: TState, text: string, attachments?: Attachment[], at: number = Date.now(), quiet = false, replyTo?: string): TState {
  const state: TState = { ...prev, blocks: prev.blocks.map((block) => ({ ...block }) as Block) };
  closeText(state, at);
  state.blocks.push({ id: ++state.seq, kind: 'user', text, attachments: attachments?.length ? attachments : undefined, at, ...(replyTo ? { replyTo } : {}) });
  if (!quiet) {
    state.status = 'running';
  }

  return state;
}

/** Rebuild a transcript from persisted items. A run that never finished (app quit mid-run) reads as stopped. */
export function fromItems(items: ThreadItem[]): TState {
  let state = emptyState();
  for (const it of items) {
    state = it.kind === 'user' ? applyUser(state, it.text, it.attachments, it.at, it.quiet, it.replyTo) : applyEvent(state, it.event, it.at);
  }

  if (state.status === 'running') {
    const stop = (target: TState): TState => ({
      ...target,
      blocks: target.blocks.map((block) => (block.kind === 'tool' && block.state === 'running' ? { ...block, state: 'stopped' as const } : block))
    });
    state = { ...stop(state), status: 'stopped' };
    eachSub(state, stop);
  }

  return state;
}

/** The `task` call with this id, wherever it is: in the conversation, or inside another sub-agent's trace. */
export function findTask(state: TState, callId: string): Extract<Block, { kind: 'tool' }> | undefined {
  const here = state.blocks.find((block) => block.kind === 'tool' && block.callId === callId && block.name === 'task');
  if (here?.kind === 'tool') {
    return here;
  }

  for (const sub of Object.values(state.subs ?? {})) {
    const found = findTask(sub, callId);
    if (found) {
      return found;
    }
  }

  return undefined;
}

export const pendingAsk = (state: TState) =>
  [...state.blocks].reverse().find((block) => block.kind === 'ask' && block.status === 'pending') as Extract<Block, { kind: 'ask' }> | undefined;

/** A request to approve a plan is answered in the conversation; other questions dock above the message box. */
export const isPlanApproval = (block: Extract<Block, { kind: 'ask' }>) => !!block.questions[0]?.isPlanApproval;

export const pendingApproval = (state: TState) =>
  [...state.blocks].reverse().find((block) => block.kind === 'approval' && block.status === 'pending') as Extract<Block, { kind: 'approval' }> | undefined;

export type { Decision };
