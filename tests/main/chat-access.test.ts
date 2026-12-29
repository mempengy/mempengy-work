import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../support/stores';
import { RunCoordinator, type RunDeps } from '@mempengy/core/runs';
import { SessionStore } from '@mempengy/core/sessions';
import { MessageSubmission } from '@mempengy/core/message-submission';
import type { ChatAccess } from '@mempengy/core/chat-access';
import { getCurrentThreadId, runInThread } from '@mempengy/core/agent/providers/thread-context';
import type { AgentEvent } from '@mempengy/shared/events';
import { chatAccessFor, carryingLend, TurnKeys } from '@mempengy/server/turn-keys';
import type { ModelLend } from '@mempengy/shared/model-lend';

const tick = () => new Promise((resolve) => setImmediate(resolve));

const LEND: ModelLend = { providerId: 'openai', key: 'turn-key-secret', kind: 'apiKey', model: 'desktop-openai:gpt-5', variant: 'high' };

type Script = (turn: number, emit: (event: AgentEvent) => void, seen: Seen) => void;
interface Seen {
  chat: string | undefined;
  model: string;
  key: string | undefined;
  heldAtStart: boolean;
}

/** A coordinator over a real turn-key store and the server's access to it, with an agent that notes what the turn could see. */
async function setup(script: Script = (_turn, emit) => emit({ type: 'run_end', threadId: 't', reason: 'done' }), access?: ChatAccess) {
  const { threads, transcripts } = openStores();
  const sessions = new SessionStore(threads, transcripts);
  const chat = await threads.create(null, 'p:m');
  const { id } = chat;
  const turnKeys = new TurnKeys();
  const real = chatAccessFor(turnKeys, { lastModelOf: (threadId) => threads.cached(threadId)?.model, isLentModel: (model) => model.startsWith('desktop-') });
  const seen: Seen[] = [];
  const calls: string[] = [];
  let sends = 0;
  const note = (options: unknown): Seen => ({
    chat: getCurrentThreadId(),
    model: (options as { model: string }).model,
    key: turnKeys.keyOf(getCurrentThreadId(), 'openai')?.key,
    heldAtStart: !!turnKeys.lendOf(id)
  });
  const agent = {
    send: async (options: unknown, _content: unknown, emit: (event: AgentEvent) => void) => {
      const view = note(options);
      seen.push(view);
      calls.push('send');
      script(++sends, emit, view);
    },
    resume: async (options: unknown, _decisions: unknown, emit: (event: AgentEvent) => void) => {
      seen.push(note(options));
      calls.push('resume');
      emit({ type: 'run_end', threadId: id, reason: 'done' });
    },
    answer: async (options: unknown, _answers: unknown, emit: (event: AgentEvent) => void) => {
      seen.push(note(options));
      calls.push('answer');
      emit({ type: 'run_end', threadId: id, reason: 'done' });
    },
    compact: async (options: unknown, emit: (event: AgentEvent) => void) => {
      seen.push(note(options));
      calls.push('compact');
      emit({ type: 'run_end', threadId: id, reason: 'done' });
    },
    stop: () => void calls.push('stop'),
    latestCheckpointId: async () => null,
    title: async () => 'A title'
  };
  // The chat's model is the one its lent key came with, read in the chat the call is made for, as the server does.
  const settings = {
    get activeModel() {
      return turnKeys.modelOf(getCurrentThreadId()) ?? 'p:default';
    },
    helperFor: () => '',
    orchestrator: { isOn: false, design: '', build: '', explore: '' },
    permissionMode: 'ask' as const,
    sandbox: { enabled: true, network: false }
  };
  const deps: RunDeps = {
    settings,
    threads,
    transcripts,
    sessions,
    agent: agent as unknown as RunDeps['agent'],
    networkApprovals: { allow: () => {}, allowListening: () => {} },
    attachments: { resolve: async (attachments) => attachments, content: async (content) => content },
    jobs: { finished: () => [], markTold: () => {} },
    projects: {
      projectOf: async () => undefined,
      allowCommand: async () => {},
      foldersOf: async () => ({ folders: [], missing: [], readOnly: false }),
      rootOf: async () => '/tmp/work',
      instructionsOf: async () => ''
    },
    tracker: { snapshot: async () => {} },
    snapshots: { track: async () => null, diff: async () => ({ files: [], additions: 0, deletions: 0, truncated: false }) },
    access: access ?? real
  };
  const runs = new RunCoordinator(deps);
  const submission = new MessageSubmission({ runs, sessions, hooks: {}, access: access ?? real });

  return { runs, submission, sessions, threads, id, turnKeys, seen, calls };
}

test('a turn uses the key and model its message was sent with, and the key is let go when the turn ends', async () => {
  const { runs, id, turnKeys, seen } = await setup();
  await carryingLend(LEND, () => runs.start(id, 'hello', []));
  await tick();
  assert.deepEqual(seen, [{ chat: id, model: 'desktop-openai:gpt-5', key: 'turn-key-secret', heldAtStart: true }]);
  assert.equal(turnKeys.lendOf(id), undefined, 'nothing is kept once the chat is quiet');
});

test("the key is written nowhere a chat is saved or shown: not the transcript, the queue or the chat's record", async () => {
  const { runs, submission, sessions, threads, id } = await setup((turn, emit) => {
    emit({ type: 'run_start', threadId: id });
    if (turn === 1) {
      void carryingLend({ ...LEND, key: 'queued-sentinel' }, () => submission.submit(id, 'second'));
      assert.match(JSON.stringify(sessions.snapshot(id).state.queue), /second/);
    }

    emit({ type: 'token', ns: [], text: 'reply' });
    emit({ type: 'run_end', threadId: id, reason: 'done' });
  });
  await carryingLend({ ...LEND, key: 'first-sentinel' }, () => submission.submit(id, 'first'));
  await tick();
  await tick();
  const everything = JSON.stringify([sessions.snapshot(id), await threads.get(id), runs.isBusy(id)]);
  assert.doesNotMatch(everything, /first-sentinel|queued-sentinel/);
});

test("a message that carries no key runs on the server's own model", async () => {
  const { runs, id, seen } = await setup();
  await carryingLend(undefined, () => runs.start(id, 'hello', []));
  await tick();
  assert.equal(seen[0].model, 'p:default');
  assert.equal(seen[0].key, undefined);
});

test('a message waiting behind a turn keeps the key for its own turn, and it is let go after the last one', async () => {
  const held: boolean[] = [];
  const { runs, submission, id, turnKeys, seen, sessions } = await setup((turn, emit, view) => {
    held.push(view.heldAtStart);
    emit({ type: 'run_start', threadId: id });
    if (turn === 1) {
      // Still running when the second message arrives: it queues, and its key is taken now, from the request that sent it.
      void carryingLend({ ...LEND, key: 'second-key' }, () => assert.equal(submission.submit(id, 'second'), 'queued'));
      assert.equal(turnKeys.lendOf(id)?.key, 'second-key');
    }

    emit({ type: 'run_end', threadId: id, reason: 'done' });
  });
  await carryingLend(LEND, () => submission.submit(id, 'first'));
  await tick();
  await tick();
  assert.deepEqual(
    seen.map((view) => view.key),
    ['turn-key-secret', 'second-key']
  );
  assert.deepEqual(held, [true, true]);
  assert.equal(turnKeys.lendOf(id), undefined);
  assert.equal(sessions.snapshot(id).state.queue?.items.length ?? 0, 0);
  void runs;
});

test('a failed turn lets the key go even though its waiting messages are held', async () => {
  const { runs, sessions, id, turnKeys } = await setup((_turn, emit) => emit({ type: 'error', message: 'boom' }));
  sessions.enqueue(id, 'second', []);
  await carryingLend(LEND, () => runs.start(id, 'first', []));
  await tick();
  await tick();
  assert.equal(sessions.snapshot(id).state.queue?.paused, true);
  assert.equal(turnKeys.lendOf(id), undefined);
});

test('a turn paused for approval lets the key go, and the answer brings its own', async () => {
  const { runs, id, turnKeys, seen } = await setup((_turn, emit) => {
    emit({ type: 'run_start', threadId: id });
    emit({ type: 'run_end', threadId: id, reason: 'interrupted' });
  });
  await carryingLend(LEND, () => runs.start(id, 'hello', []));
  await tick();
  await tick();
  assert.equal(turnKeys.lendOf(id), undefined, 'nothing runs while the chat waits for the person');
  assert.equal(seen.length, 1);
});

test('every call that continues a turn takes the key its request carries, and runs inside the chat', async () => {
  const { runs, id, seen } = await setup();
  await carryingLend(LEND, () => runs.resume(id, []));
  await tick();
  await carryingLend({ ...LEND, key: 'later-key' }, () => runs.answer(id, 'call-1', null));
  await tick();
  await carryingLend({ ...LEND, key: 'last-key' }, () => runs.compact(id));
  await tick();
  assert.deepEqual(
    seen.map((view) => [view.chat, view.key]),
    [
      [id, 'turn-key-secret'],
      [id, 'later-key'],
      [id, 'last-key']
    ]
  );
});

test('a turn nobody sent a key for, in a chat that last ran on a lent model, is refused instead of running on another model', async () => {
  const { runs, sessions, threads, id, calls } = await setup();
  await threads.setModel(id, 'desktop-openai:gpt-5');
  runs.start(id, 'a background nudge', []);
  await tick();
  assert.deepEqual(calls, [], 'the agent is never asked');
  const state = sessions.snapshot(id).state;
  assert.equal(state.status, 'error');
  assert.match((state.blocks.at(-1) as { message: string }).message, /own model key/);
});

test("a person who stopped lending can still run the chat on the server's model", async () => {
  const { runs, threads, id, seen } = await setup();
  await threads.setModel(id, 'desktop-openai:gpt-5');
  await carryingLend(undefined, () => runs.start(id, 'hello', []));
  await tick();
  assert.equal(seen[0].model, 'p:default');
});

test("a chat started from inside another chat's turn works on what that turn was lent", async () => {
  const { runs, id, threads, turnKeys, seen } = await setup();
  const workerChat = await threads.create(null, 'p:m');
  const worker = workerChat.id;
  turnKeys.grant(id, LEND);
  runInThread(id, () => runs.start(worker, 'do the thing', []));
  await tick();
  assert.equal(seen.at(-1)?.chat, worker);
  assert.equal(seen.at(-1)?.key, 'turn-key-secret');
  assert.equal(seen.at(-1)?.model, 'desktop-openai:gpt-5');
  assert.equal(turnKeys.lendOf(worker), undefined, 'its own turn is over, so it let go');
});

test('without access, runs behave as before', async () => {
  const { runs, id, seen } = await setup(undefined, undefined);
  runs.start(id, 'hello', []);
  await tick();
  assert.equal(seen.length, 1);
});
