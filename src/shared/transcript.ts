import { manifests } from '../../contrib/shared';
import type { Attachment } from './attachments';
import type { AskAnswer, AskQuestion } from './events';
import type { AgentEvent, Decision, TurnChanges } from './events';
import type { Queue } from './queue';
import type { Shown } from './shown';
import { assertNever } from './assert-never';
import type { ThreadItem } from './ipc';
import type { Actor } from './actor';

export type Todo = { content: string; status: 'pending' | 'in_progress' | 'completed' };
export type Request = { call: { id: string; name: string; args: Record<string, unknown> }; allowed: string[]; description?: string };

export type Block =
  /** `replyTo`: the expert(s) this message was sent to alone. */
  | { id: number; kind: 'user'; text: string; attachments?: Attachment[]; at?: number; replyTo?: string }
  | { id: number; kind: 'model_change'; from: string; to: string }
  | {
      id: number;
      kind: 'text';
      text: string;
      streaming: boolean;
      at?: number;
      /** Written during a huddle: the persona's words get its name and avatar. */ inHuddle?: boolean;
    }
  | { id: number; kind: 'huddle_post'; from: Actor; name: string; text: string; mentions: string[] }
  | { id: number; kind: 'huddle_marker'; at: 'start' | 'end'; huddleId: string; goal?: string; title?: string; ts?: number }
  | {
      id: number;
      kind: 'tool';
      callId: string;
      name: string;
      args: Record<string, unknown>;
      state: 'running' | 'done' | 'error' | 'waiting';
      output?: string;
      image?: string;
      sub: boolean;
    }
  | { id: number; kind: 'plan'; todos: Todo[] }
  | { id: number; kind: 'approval'; requests: Request[]; status: 'pending' | 'approved' | 'rejected' | 'edited' }
  | { id: number; kind: 'ask'; callId: string; questions: AskQuestion[]; answers?: AskAnswer[] | null; status: 'pending' | 'answered' | 'skipped' }
  | { id: number; kind: 'thought'; text: string; streaming: boolean; startedAt: number; ms?: number }
  | { id: number; kind: 'a2ui'; surface: string }
  | { id: number; kind: 'show'; shown: Shown }
  | { id: number; kind: 'compacted'; summary?: string; streaming?: boolean; startedAt?: number }
  | ({ id: number; kind: 'changes' } & TurnChanges)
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
  /** What each sub-agent did, keyed by the id of the `task` tool call that delegated the work. Read-only traces. */
  subs?: Record<string, TState>;
}

export const emptyState = (): TState => ({ blocks: [], status: 'idle', seq: 0 });

/** Tools that stay standalone on their own row instead of folding into an activity group. */
export const STANDALONE_TOOLS = new Set([
  'task',
  'artifact_create',
  ...manifests.flatMap((m) => Object.entries(m.tools ?? {}).flatMap(([name, t]) => (t.view ? [name] : [])))
]);

/** Whether the standalone ThinkingRow should appear: before the turn emits any block, right after a finished AI message or standalone tool while running, or while compacting before its summary streams. */
export function shouldShowInitialThinking(s: TState): boolean {
  if (s.status !== 'running') {
    return false;
  }

  const visible = s.blocks.filter((b) => !(b.kind === 'approval' && b.status === 'approved'));
  const last = visible[visible.length - 1];
  if (s.compacting) {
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
export function lastUserAt(s: TState): number | undefined {
  for (let i = s.blocks.length - 1; i >= 0; i--) {
    const b = s.blocks[i];
    if (b.kind === 'user') {
      return b.at;
    }
  }

  return undefined;
}

/** Timestamp that anchors the ThinkingRow elapsed timer: the current compaction start, current run start, or latest user message. */
export function thinkingStartedAt(s: TState): number | undefined {
  if (s.compacting && s.compactingAt !== undefined) {
    return s.compactingAt;
  }

  return s.runStartedAt ?? lastUserAt(s);
}

const closeText = (s: TState, at: number) => {
  const l = s.blocks[s.blocks.length - 1];
  if (l?.kind === 'text' || l?.kind === 'compacted') {
    l.streaming = false;
  }

  if (l?.kind === 'thought' && l.streaming) {
    l.streaming = false;
    l.ms = at - l.startedAt;
  }
};

const haltRunning = (s: TState, at: number) => {
  for (const b of s.blocks) {
    if (b.kind === 'tool' && (b.state === 'running' || b.state === 'waiting')) {
      b.state = 'error';
    } else if (b.kind === 'text' || b.kind === 'compacted') {
      b.streaming = false;
    } else if (b.kind === 'thought' && b.streaming) {
      b.streaming = false;
      b.ms = at - b.startedAt;
    }
  }

  eachSub(s, (sub) => {
    const copy: TState = { ...sub, blocks: sub.blocks.map((b) => ({ ...b }) as Block) };
    haltRunning(copy, at);

    return copy;
  });
};

/** The delegation a sub-agent event belongs to. Old saved events have no `task`: they go to the newest delegation still running. */
function delegationOf(s: TState, ev: { task?: string }): string | undefined {
  if (ev.task) {
    return ev.task;
  }

  const t = [...s.blocks].reverse().find((b) => b.kind === 'tool' && b.name === 'task' && (b.state === 'running' || b.state === 'waiting'));

  return t?.kind === 'tool' ? t.callId : undefined;
}

/** Apply a change to every sub-agent transcript (a tool waiting for approval can be inside one). */
const eachSub = (s: TState, f: (sub: TState) => TState) => {
  if (!s.subs) {
    return;
  }

  s.subs = Object.fromEntries(Object.entries(s.subs).map(([k, v]) => [k, f(v)]));
};

/**
 * Pure reducer: a transcript is just a fold over persisted items followed by live events.
 * `at` is when the event happened (ms). It is a parameter so the same events always fold to the same state, wherever they are folded.
 */
export function applyEvent(prev: TState, ev: AgentEvent, at: number = Date.now()): TState {
  // A sub-agent's work is kept in its own transcript, shown on demand, not in the conversation.
  if (
    (ev.type === 'token' ||
      ev.type === 'thought' ||
      ev.type === 'tool_start' ||
      ev.type === 'tool_end' ||
      ev.type === 'todos' ||
      ev.type === 'a2ui' ||
      ev.type === 'show') &&
    ev.ns?.length
  ) {
    const key = delegationOf(prev, ev);
    if (!key) {
      return prev;
    }

    const inner = prev.subs?.[key] ?? emptyState();

    return { ...prev, subs: { ...prev.subs, [key]: applyEvent(inner, { ...ev, ns: [], task: undefined } as AgentEvent, at) } };
  }

  const s: TState = { ...prev, blocks: prev.blocks.map((b) => ({ ...b }) as Block) };
  const id = () => ++s.seq;
  switch (ev.type) {
    case 'run_start':
      s.status = 'running';
      s.runStartedAt = at;
      break;
    case 'model_change':
      closeText(s, at);
      s.blocks.push({ id: id(), kind: 'model_change', from: ev.from, to: ev.to });
      break;
    case 'usage':
      s.usage = { input: ev.input, limit: ev.limit };
      break;
    case 'compacting': {
      s.compacting = true;
      s.compactingAt ??= at;
      const l = s.blocks[s.blocks.length - 1];
      if (!(l?.kind === 'compacted' && l.streaming)) {
        closeText(s, at);
        s.blocks.push({ id: id(), kind: 'compacted', streaming: true, startedAt: at });
      }

      break;
    }

    case 'thought': {
      const l = s.blocks[s.blocks.length - 1];
      if (l?.kind === 'thought' && l.streaming) {
        l.text += ev.text;
      } else {
        closeText(s, at);
        s.blocks.push({ id: id(), kind: 'thought', text: ev.text, streaming: true, startedAt: at });
      }

      break;
    }

    case 'summary_token': {
      s.compacting = true;
      s.compactingAt ??= at;
      const l = s.blocks[s.blocks.length - 1];
      if (l?.kind === 'compacted' && l.streaming) {
        if (l.summary || ev.text.trim()) {
          l.summary = (l.summary ?? '') + ev.text;
        }
      } else if (ev.text.trim()) {
        closeText(s, at);
        s.blocks.push({ id: id(), kind: 'compacted', summary: ev.text, streaming: true, startedAt: s.compactingAt ?? at });
      }

      break;
    }

    case 'compacted': {
      s.compacting = false;
      s.compactingAt = undefined;
      const live = [...s.blocks].reverse().find((b) => b.kind === 'compacted' && (b.streaming || b.startedAt !== undefined));
      if (live?.kind === 'compacted') {
        live.streaming = false;
        live.startedAt = undefined;
        live.summary = ev.summary ?? live.summary;
      } else {
        closeText(s, at);
        s.blocks.push({ id: id(), kind: 'compacted', summary: ev.summary });
      }

      break;
    }

    case 'token': {
      const l = s.blocks[s.blocks.length - 1];
      if (l?.kind === 'thought') {
        closeText(s, at);
      } // the answer starts: the thought is done

      if (l?.kind === 'text' && l.streaming) {
        l.text += ev.text;
      } else {
        s.blocks.push({ id: id(), kind: 'text', text: ev.text, streaming: true, at, ...(s.inHuddle ? { inHuddle: true } : {}) });
      }

      break;
    }

    case 'tool_start': {
      closeText(s, at);
      if (ev.call.name === 'write_todos' || ev.call.name === 'ask_user' || ev.call.name === 'a2ui_show') {
        break;
      } // shown as the Plan card / the question card / the visual card

      if (s.blocks.some((b) => b.kind === 'tool' && b.callId === ev.call.id)) {
        break;
      } // replayed after resume

      s.blocks.push({ id: id(), kind: 'tool', callId: ev.call.id, name: ev.call.name, args: ev.call.args, state: 'running', sub: false });
      break;
    }

    case 'tool_end': {
      const t = s.blocks.find((b) => b.kind === 'tool' && b.callId === ev.id);
      if (t?.kind === 'tool') {
        t.state = ev.error ? 'error' : 'done';
        t.output = ev.output;
        if (ev.image) {
          t.image = ev.image;
        }
      }

      break;
    }

    case 'todos': {
      const p = s.blocks.find((b) => b.kind === 'plan');
      if (p?.kind === 'plan') {
        p.todos = ev.todos;
      } else {
        closeText(s, at);
        s.blocks.push({ id: id(), kind: 'plan', todos: ev.todos });
      }

      break;
    }

    case 'a2ui': {
      closeText(s, at);
      s.blocks.push({ id: id(), kind: 'a2ui', surface: ev.surface });
      break;
    }

    case 'show': {
      closeText(s, at);
      s.blocks.push({ id: id(), kind: 'show', shown: ev.show });
      break;
    }

    case 'interrupt': {
      closeText(s, at);
      for (const r of ev.requests) {
        const t = s.blocks.find((b) => b.kind === 'tool' && b.callId === r.call.id);
        if (t?.kind === 'tool') {
          t.state = 'waiting';
        }

        // Approval for a tool a sub-agent wants to run: the question is asked here, and its trace shows the tool waiting.
        eachSub(s, (sub) => ({
          ...sub,
          blocks: sub.blocks.map((b) => (b.kind === 'tool' && b.callId === r.call.id ? { ...b, state: 'waiting' as const } : b))
        }));
      }

      s.blocks.push({ id: id(), kind: 'approval', requests: ev.requests, status: 'pending' });
      s.status = 'approval';
      break;
    }

    case 'ask': {
      closeText(s, at);
      if (!s.blocks.some((b) => b.kind === 'ask' && b.callId === ev.callId)) {
        s.blocks.push({ id: id(), kind: 'ask', callId: ev.callId, questions: ev.questions, status: 'pending' });
      }

      s.status = 'approval'; // paused until the user answers
      break;
    }

    case 'answered': {
      const a = s.blocks.find((b) => b.kind === 'ask' && b.callId === ev.callId);
      if (a?.kind === 'ask') {
        a.answers = ev.answers;
        a.status = ev.answers ? 'answered' : 'skipped';
      }

      s.status = 'running';
      break;
    }

    case 'decision': {
      const a = [...s.blocks].reverse().find((b) => b.kind === 'approval');
      if (a?.kind === 'approval') {
        const d = ev.decisions;
        a.status = d.every((x) => x.type === 'reject') ? 'rejected' : d.some((x) => x.type === 'edit') ? 'edited' : 'approved';
      }

      for (const b of s.blocks) {
        if (b.kind === 'tool' && b.state === 'waiting') {
          b.state = 'running';
        }
      }

      eachSub(s, (sub) => ({ ...sub, blocks: sub.blocks.map((b) => (b.kind === 'tool' && b.state === 'waiting' ? { ...b, state: 'running' as const } : b)) }));
      s.status = 'running';
      break;
    }

    case 'run_end':
      if (s.compacting) {
        s.blocks = s.blocks.filter((b) => !(b.kind === 'compacted' && (b.streaming || b.startedAt !== undefined)));
      }

      s.compacting = false;
      s.compactingAt = undefined;
      s.runStartedAt = undefined;
      closeText(s, at);
      s.status = ev.reason === 'interrupted' ? 'approval' : ev.reason === 'stopped' ? 'stopped' : 'idle';
      if (ev.reason === 'stopped') {
        haltRunning(s, at);
      }

      break;
    case 'huddle_post':
      closeText(s, at);
      s.blocks.push({ id: id(), kind: 'huddle_post', from: ev.from, name: ev.name, text: ev.text, mentions: ev.mentions });
      break;
    case 'huddle_marker':
      closeText(s, at);
      s.inHuddle = ev.at === 'start';
      s.blocks.push({ id: id(), kind: 'huddle_marker', at: ev.at, huddleId: ev.huddleId, goal: ev.goal, title: ev.title, ts: ev.ts });
      break;
    case 'turn_changes':
      closeText(s, at);
      s.blocks.push({ id: id(), kind: 'changes', ...ev.changes });
      break;
    case 'error':
      if (s.compacting) {
        s.blocks = s.blocks.filter((b) => !(b.kind === 'compacted' && (b.streaming || b.startedAt !== undefined)));
      }

      s.compacting = false;
      s.compactingAt = undefined;
      s.runStartedAt = undefined;
      haltRunning(s, at);
      s.blocks.push({ id: id(), kind: 'error', message: ev.message });
      s.status = 'error';
      break;
    case 'model_status': // where the model call is, shown on the thinking row, not a block
    case 'tool_draft': // a line under the transcript while the call is written, not a block
    case 'artifact_draft': // shown in the artifact editor, not in the transcript
    case 'artifact_changed': // the artifact editor refreshes, not the transcript
    case 'huddle_state': // the roster in the chat header, not the transcript
    case 'huddle_replying': // the line above the composer, not the transcript
    case 'huddle_draft': // a ghost message on the floor, not the transcript
    case 'title': // saved on the thread, not a transcript block
      break;
    default:
      assertNever(ev);
  }

  return s;
}

/** A user message. It starts a run, so the chat reads as running, unless it is `quiet`: a message to huddle experts, which no run of this chat follows. */
export function applyUser(prev: TState, text: string, attachments?: Attachment[], at: number = Date.now(), quiet = false, replyTo?: string): TState {
  const s: TState = { ...prev, blocks: prev.blocks.map((b) => ({ ...b }) as Block) };
  closeText(s, at);
  s.blocks.push({ id: ++s.seq, kind: 'user', text, attachments: attachments?.length ? attachments : undefined, at, ...(replyTo ? { replyTo } : {}) });
  if (!quiet) {
    s.status = 'running';
  }

  return s;
}

/** Rebuild a transcript from persisted items. A run that never finished (app quit mid-run) reads as stopped. */
export function fromItems(items: ThreadItem[]): TState {
  let s = emptyState();
  for (const it of items) {
    s = it.kind === 'user' ? applyUser(s, it.text, it.attachments, it.at, it.quiet, it.replyTo) : applyEvent(s, it.event, it.at);
  }

  if (s.status === 'running') {
    const stop = (t: TState): TState => ({
      ...t,
      blocks: t.blocks.map((b) => (b.kind === 'tool' && b.state === 'running' ? { ...b, state: 'error' as const } : b))
    });
    s = { ...stop(s), status: 'stopped' };
    eachSub(s, stop);
  }

  return s;
}

/** The `task` call with this id, wherever it is: in the conversation, or inside another sub-agent's trace. */
export function findTask(s: TState, callId: string): Extract<Block, { kind: 'tool' }> | undefined {
  const here = s.blocks.find((b) => b.kind === 'tool' && b.callId === callId && b.name === 'task');
  if (here?.kind === 'tool') {
    return here;
  }

  for (const sub of Object.values(s.subs ?? {})) {
    const t = findTask(sub, callId);
    if (t) {
      return t;
    }
  }

  return undefined;
}

export const pendingAsk = (s: TState) =>
  [...s.blocks].reverse().find((b) => b.kind === 'ask' && b.status === 'pending') as Extract<Block, { kind: 'ask' }> | undefined;

export const pendingApproval = (s: TState) =>
  [...s.blocks].reverse().find((b) => b.kind === 'approval' && b.status === 'pending') as Extract<Block, { kind: 'approval' }> | undefined;

export type { Decision };
