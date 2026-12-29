import { storageRegistry } from '@mempengy/core/storage';
// Measures the paths that decide how smooth the app feels, without Electron: a streamed reply through the main process's session store
// (the part that can block every window's IPC), the same reply folded the way a window folds it, and opening a long chat from disk.
// Run `npm run bench`. See tools/bench/README.md for what each number means.
import { performance } from 'node:perf_hooks';
import { openFeatureDatabase } from '../src/main/persistence/sqlite-features';
import { tmpdir } from 'node:os';
import { createWorkerData, type WorkerDatabase } from '@mempengy/features/worker/data/database';
import { WorkerStore } from '@mempengy/features/worker/server/store';
import { migrationModules } from '@mempengy/features/worker/data/migrations';
import { joinHits } from '@mempengy/core/search-hits';
import { openStores } from '../../tests/support/stores';
import { SessionStore, type Sink } from '@mempengy/core/sessions';
import { foldItem } from '@mempengy/shared/session';
import { emptyState } from '@mempengy/shared/transcript';

const TOKEN_COUNT = 2000;
const LONG_CHAT_TURNS = 500;
const SAMPLE_RUNS = 5;
const SEARCH_CHATS = 2000;

export interface BenchResult {
  [metric: string]: number;
}

const median = (numbers: number[]) => [...numbers].sort((left, right) => left - right)[Math.floor(numbers.length / 2)];
const percentile = (numbers: number[], fraction: number) =>
  [...numbers].sort((left, right) => left - right)[Math.min(numbers.length - 1, Math.floor(numbers.length * fraction))];
const round = (value: number) => Math.round(value * 100) / 100;

async function newStores() {
  const { threads, transcripts } = openStores();
  const sessions = new SessionStore(threads, transcripts);

  return { threads, transcripts, sessions, threadId: (await threads.create(null, 'model')).id };
}

/** One streamed reply, sent to one window that copies each delta the way IPC does. */
async function streamReply(): Promise<{ emitMicroseconds: number[]; deltaCount: number; totalMilliseconds: number }> {
  const { sessions, threadId } = await newStores();
  let deltaCount = 0;
  const sink: Sink = {
    send: (delta) => {
      deltaCount++;
      JSON.parse(JSON.stringify(delta));
    },
    alive: () => true
  };
  sessions.attach(sink);
  await sessions.user(threadId, 'write a long answer', { attachments: [], checkpointId: null });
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
async function openLongChat(): Promise<number> {
  const { sessions, threadId, transcripts, threads } = await newStores();
  for (let turn = 0; turn < LONG_CHAT_TURNS; turn++) {
    await sessions.user(threadId, `question ${turn}`, { attachments: [], checkpointId: null });
    sessions.emit(threadId, { type: 'run_start', threadId });
    sessions.emit(threadId, { type: 'token', ns: [], text: `an answer to question ${turn}, with a few words in it` });
    sessions.emit(threadId, { type: 'tool_start', ns: [], call: { id: `c${turn}`, name: 'ls', args: {} } });
    sessions.emit(threadId, { type: 'tool_end', ns: [], id: `c${turn}`, name: 'ls', output: 'file-a\nfile-b' });
    sessions.emit(threadId, { type: 'run_end', threadId, reason: 'done' });
  }

  const reopened = new SessionStore(threads, transcripts);
  const started = performance.now();
  await sessions.flush();
  await reopened.ensure(threadId);

  return performance.now() - started;
}

/** Heap kept after opening and dropping many chats. A leak shows as growth that a second pass does not give back. */
async function heapAfterManyChats(): Promise<number> {
  const { sessions, threads } = await newStores();
  for (let chat = 0; chat < 30; chat++) {
    const threadId = (await threads.create(null, 'model')).id;
    await sessions.user(threadId, 'hello', { attachments: [], checkpointId: null });
    sessions.emit(threadId, { type: 'token', ns: [], text: 'hi' });
    sessions.drop(threadId);
  }

  globalThis.gc?.();

  return process.memoryUsage().heapUsed / 1024 / 1024;
}

/** The sidebar's search box on a long history: the transcripts alone, then joined with what a feature finds in its own database. */
async function searchHistory(): Promise<{ transcriptMilliseconds: number; joinedMilliseconds: number }> {
  const { threads, transcripts } = openStores();
  for (let i = 0; i < SEARCH_CHATS; i++) {
    const chatId = (await threads.create(null, 'model', { title: `Chat ${i}` })).id;
    await transcripts.appendUser(chatId, `Question ${i}: how does the authentication token refresh work in module ${i % 17}?`);
  }

  await transcripts.flushAll();
  const featureDatabase = await openFeatureDatabase<WorkerDatabase>(':memory:', migrationModules);
  const workers = new WorkerStore(createWorkerData({ db: featureDatabase, blobs: storageRegistry.createLazyBlobStore('memory:'), ownerId: 'local' }), tmpdir());
  for (let i = 0; i < 30; i++) {
    await workers.register({ threadId: `w${i}`, parentThreadId: 'p', name: `auth ${i}`, branch: 'b', path: '/tmp/w', baseCommit: 'c' });
  }

  const time = async (run: () => Promise<unknown>) => {
    const samples: number[] = [];
    for (let i = 0; i < SAMPLE_RUNS * 4; i++) {
      const start = performance.now();
      await run();
      samples.push(performance.now() - start);
    }

    return median(samples);
  };

  return {
    transcriptMilliseconds: await time(() => transcripts.search('authentication token')),
    joinedMilliseconds: await time(async () => joinHits(await transcripts.search('authentication token'), workers.search('authentication token', 20), 20))
  };
}

export async function measure(): Promise<BenchResult> {
  const search = await searchHistory();

  const replies = [];
  const openTimes = [];
  for (let i = 0; i < SAMPLE_RUNS; i++) {
    replies.push(await streamReply());
    openTimes.push(await openLongChat());
  }

  const allEmits = replies.flatMap((reply) => reply.emitMicroseconds);

  return {
    'stream: emit per token, median (µs)': round(median(allEmits)),
    'stream: emit per token, p99 (µs)': round(percentile(allEmits, 0.99)),
    'stream: slowest single emit (µs)': round(Math.max(...allEmits)),
    [`stream: ${TOKEN_COUNT} tokens end to end (ms)`]: round(median(replies.map((reply) => reply.totalMilliseconds))),
    'stream: deltas sent to a window': replies[0].deltaCount,
    [`window: fold ${TOKEN_COUNT} tokens (ms)`]: round(median(Array.from({ length: SAMPLE_RUNS }, foldReply))),
    [`open: ${LONG_CHAT_TURNS}-turn chat from disk (ms)`]: round(median(openTimes)),
    [`search: ${SEARCH_CHATS} chats, transcripts only (ms)`]: round(search.transcriptMilliseconds),
    [`search: ${SEARCH_CHATS} chats, joined with a feature's hits (ms)`]: round(search.joinedMilliseconds),
    'memory: heap after 30 chats opened and dropped (MB)': round(await heapAfterManyChats())
  };
}

if (import.meta.main) {
  const result = await measure();
  for (const [metric, value] of Object.entries(result)) {
    console.log(`${metric.padEnd(58)} ${value}`);
  }
}
