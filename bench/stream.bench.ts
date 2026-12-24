// Measures the paths that decide how smooth the app feels, without Electron: a streamed reply through the main process's session store
// (the part that can block every window's IPC), the same reply folded the way a window folds it, and opening a long chat from disk.
// Run `npm run bench`. See bench/README.md for what each number means.
import { performance } from 'node:perf_hooks';
import { openStores } from '../tests/support/stores';
import { SessionStore, type Sink } from '../src/main/sessions';
import { foldItem, type ChatDelta } from '../src/shared/session';
import { emptyState } from '../src/shared/transcript';

const TOKEN_COUNT = 2000;
const LONG_CHAT_TURNS = 500;
const SAMPLE_RUNS = 5;

export interface BenchResult {
  [metric: string]: number;
}

const median = (numbers: number[]) => [...numbers].sort((left, right) => left - right)[Math.floor(numbers.length / 2)];
const percentile = (numbers: number[], fraction: number) =>
  [...numbers].sort((left, right) => left - right)[Math.min(numbers.length - 1, Math.floor(numbers.length * fraction))];
const round = (value: number) => Math.round(value * 100) / 100;

function newStores() {
  const { threads, transcripts } = openStores();
  const sessions = new SessionStore(threads, transcripts);

  return { threads, transcripts, sessions, threadId: threads.create(null, 'model').id };
}

/** One streamed reply, sent to one window that copies each delta the way IPC does. */
function streamReply(): { emitMicroseconds: number[]; deltaCount: number; totalMilliseconds: number } {
  const { sessions, threadId } = newStores();
  let deltaCount = 0;
  const sink: Sink = {
    send: (delta) => {
      deltaCount++;
      JSON.parse(JSON.stringify(delta));
    },
    alive: () => true
  };
  sessions.attach(sink);
  sessions.user(threadId, 'write a long answer', { attachments: [], checkpointId: null });
  sessions.emit(threadId, { type: 'run_start', threadId });

  const emitMicroseconds: number[] = [];
  const started = performance.now();
  for (let i = 0; i < TOKEN_COUNT; i++) {
    const before = performance.now();
    sessions.emit(threadId, { type: 'token', ns: [], text: `word${i} ` });
    emitMicroseconds.push((performance.now() - before) * 1000);
  }

  sessions.emit(threadId, { type: 'run_end', threadId, reason: 'done' });

  return { emitMicroseconds, deltaCount, totalMilliseconds: performance.now() - started };
}

/** A window folds every delta into the chat's state. */
function foldReply(): number {
  let state = emptyState();
  const started = performance.now();
  state = foldItem(state, { kind: 'user', text: 'write a long answer', attachments: [] }, 0);
  for (let i = 0; i < TOKEN_COUNT; i++) {
    state = foldItem(state, { kind: 'event', event: { type: 'token', ns: [], text: `word${i} ` } }, i);
  }

  return performance.now() - started;
}

/** A chat with many turns is saved, then read back by a fresh store, as when the user opens an old chat. */
function openLongChat(): number {
  const { sessions, threadId, transcripts, threads } = newStores();
  for (let turn = 0; turn < LONG_CHAT_TURNS; turn++) {
    sessions.user(threadId, `question ${turn}`, { attachments: [], checkpointId: null });
    sessions.emit(threadId, { type: 'run_start', threadId });
    sessions.emit(threadId, { type: 'token', ns: [], text: `an answer to question ${turn}, with a few words in it` });
    sessions.emit(threadId, { type: 'tool_start', ns: [], call: { id: `c${turn}`, name: 'ls', args: {} } });
    sessions.emit(threadId, { type: 'tool_end', ns: [], id: `c${turn}`, name: 'ls', output: 'file-a\nfile-b' });
    sessions.emit(threadId, { type: 'run_end', threadId, reason: 'done' });
  }

  const reopened = new SessionStore(threads, transcripts);
  const started = performance.now();
  reopened.snapshot(threadId);

  return performance.now() - started;
}

/** Heap kept after opening and dropping many chats. A leak shows as growth that a second pass does not give back. */
function heapAfterManyChats(): number {
  const { sessions, threads } = newStores();
  for (let chat = 0; chat < 30; chat++) {
    const threadId = threads.create(null, 'model').id;
    sessions.user(threadId, 'hello', { attachments: [], checkpointId: null });
    sessions.emit(threadId, { type: 'token', ns: [], text: 'hi' });
    sessions.drop(threadId);
  }

  globalThis.gc?.();

  return process.memoryUsage().heapUsed / 1024 / 1024;
}

export function measure(): BenchResult {
  const replies = Array.from({ length: SAMPLE_RUNS }, streamReply);
  const allEmits = replies.flatMap((reply) => reply.emitMicroseconds);

  return {
    'stream: emit per token, median (µs)': round(median(allEmits)),
    'stream: emit per token, p99 (µs)': round(percentile(allEmits, 0.99)),
    'stream: slowest single emit (µs)': round(Math.max(...allEmits)),
    [`stream: ${TOKEN_COUNT} tokens end to end (ms)`]: round(median(replies.map((reply) => reply.totalMilliseconds))),
    'stream: deltas sent to a window': replies[0].deltaCount,
    [`window: fold ${TOKEN_COUNT} tokens (ms)`]: round(median(Array.from({ length: SAMPLE_RUNS }, foldReply))),
    [`open: ${LONG_CHAT_TURNS}-turn chat from disk (ms)`]: round(median(Array.from({ length: SAMPLE_RUNS }, openLongChat))),
    'memory: heap after 30 chats opened and dropped (MB)': round(heapAfterManyChats())
  };
}

if (import.meta.main) {
  const result = measure();
  for (const [metric, value] of Object.entries(result)) {
    console.log(`${metric.padEnd(58)} ${value}`);
  }
}
