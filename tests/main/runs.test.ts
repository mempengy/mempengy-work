import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../support/stores';
import { RunCoordinator, type RunDeps } from '@mempengy/core/runs';
import { SessionStore } from '@mempengy/core/sessions';
import type { AgentEvent } from '@mempengy/shared/events';
import { RunLeases, runWithLease } from '@mempengy/core/run-leases';
import type { AgentDecision } from '@mempengy/core/agent/service';

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function eventually(isDone: () => boolean) {
  for (let i = 0; i < 400 && !isDone(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  assert.ok(isDone(), 'it did not happen in time');
}

async function setup(
  script: (turn: number, emit: (e: AgentEvent) => void) => void = (_n, emit) => {
    emit({ type: 'run_start', threadId: 't' });
    emit({ type: 'token', ns: [], text: 'hi' });
    emit({ type: 'run_end', threadId: 't', reason: 'done' });
  },
  model = 'p:m'
) {
  const { threads, transcripts, appDb } = openStores();
  const sessions = new SessionStore(threads, transcripts);
  const id = (await threads.create(null, model)).id;
  const calls: string[] = [];
  const permissions: unknown[] = [];
  let sends = 0;
  const agent = {
    send: async (options: unknown, content: unknown, emit: (e: AgentEvent) => void) => {
      permissions.push((options as { permission?: unknown }).permission);
      calls.push(`send:${typeof content === 'string' ? content : '[parts]'}`);
      script(++sends, emit);
    },
    resume: async (_o: unknown, decisions: AgentDecision[], emit: (e: AgentEvent) => void) => {
      calls.push(`resume:${decisions.map((decision) => decision.type).join(',')}`);
      emit({ type: 'run_end', threadId: id, reason: 'done' });
    },
    answer: async (_o: unknown, answers: unknown, emit: (e: AgentEvent) => void) => {
      calls.push(`answer:${answers === null ? 'skipped' : 'given'}`);
      emit({ type: 'run_end', threadId: id, reason: 'done' });
    },
    compact: async () => void calls.push('compact'),
    stop: () => void calls.push('stop'),
    latestCheckpointId: async () => null,
    title: async () => 'A written title'
  };
  const settings = {
    activeModel: 'p:m',
    helperFor: () => '',
    orchestrator: { isOn: false, design: '', build: '', explore: '' },
    permissionMode: 'ask' as const,
    sandbox: { enabled: true, network: false }
  };
  const snapshots: string[] = [];
  const deps: RunDeps = {
    settings,
    threads,
    transcripts,
    sessions,
    agent: agent as unknown as RunDeps['agent'],
    networkApprovals: { allow: (chatId) => void calls.push(`network:${chatId}`), allowListening: (chatId) => void calls.push(`listen:${chatId}`) },
    attachments: { resolve: async (attachments) => attachments, content: async (content) => content },
    jobs: { finished: () => [], markTold: () => {} },
    projects: {
      projectOf: async () => undefined,
      allowCommand: async () => {},
      foldersOf: async () => ({ folders: [], missing: [], readOnly: false }),
      rootOf: async () => '/tmp/work',
      instructionsOf: async () => ''
    },
    tracker: { snapshot: async (_t, _r, paths) => void snapshots.push(paths) },
    snapshots: { track: async () => null, diff: async () => ({ files: [], additions: 0, deletions: 0, truncated: false }) }
  };

  return { runs: new RunCoordinator(deps), threads, transcripts, sessions, id, calls, settings, snapshots, deps, permissions, appDb };
}

test('a message is recorded, the run streams into the chat, and the chat ends idle', async () => {
  const { runs, sessions, id } = await setup();
  runs.start(id, 'hello', []);
  await tick();
  const st = sessions.snapshot(id).state;
  assert.deepEqual(
    st.blocks.map((block) => block.kind),
    ['user', 'text']
  );
  assert.equal(st.status, 'idle');
});

test('with no model connected the chat gets a plain error and the agent is never asked', async () => {
  const { runs, sessions, id, calls, settings } = await setup();
  settings.activeModel = '';
  runs.start(id, 'hello', []);
  await tick();
  assert.deepEqual(calls, []);
  const st = sessions.snapshot(id).state;
  assert.equal(st.status, 'error');
  assert.match((st.blocks[0] as { message: string }).message, /No model yet/);
});

test('losing the model before dispatch keeps the queued message until it can be retried', async () => {
  const { runs, sessions, id, settings, calls } = await setup((_index, emit) => {
    settings.activeModel = '';
    emit({ type: 'run_end', threadId: id, reason: 'done' });
  });
  sessions.enqueue(id, 'second', []);
  runs.start(id, 'first', []);
  await tick();
  const queue = sessions.snapshot(id).state.queue!;
  assert.equal(queue.paused, true);
  assert.equal(queue.items[0].text, 'second');
  runs.sendNow(id, queue.items[0].id);
  await tick();
  assert.deepEqual(sessions.snapshot(id).state.queue?.items, queue.items);
  settings.activeModel = 'p:m';
  sessions.resumeQueue(id);
  runs.resumeQueue(id);
  await tick();
  assert.deepEqual(calls, ['send:first', 'send:second']);
});

test('when a run ends, the next waiting message is sent, one at a time', async () => {
  const { runs, sessions, id, calls } = await setup();
  sessions.enqueue(id, 'second', []);
  sessions.enqueue(id, 'third', []);
  runs.start(id, 'first', []);
  await tick();
  await tick();
  assert.deepEqual(calls, ['send:first', 'send:second', 'send:third']);
  assert.equal(sessions.snapshot(id).state.queue?.items.length, 0);
});

test('a failed run holds the waiting messages instead of sending them', async () => {
  const { runs, sessions, id, calls } = await setup((_n, emit) => emit({ type: 'error', message: 'boom' }));
  sessions.enqueue(id, 'second', []);
  runs.start(id, 'first', []);
  await tick();
  assert.deepEqual(calls, ['send:first']);
  assert.equal(sessions.snapshot(id).state.queue?.paused, true);
});

test('resuming a paused queue sends the next message even though the chat reads as failed', async () => {
  const { runs, sessions, id, calls } = await setup((callIndex, emit) =>
    callIndex === 1 ? emit({ type: 'error', message: 'boom' }) : emit({ type: 'run_end', threadId: id, reason: 'done' })
  );
  sessions.enqueue(id, 'second', []);
  runs.start(id, 'first', []);
  await tick();
  sessions.resumeQueue(id);
  runs.resumeQueue(id);
  await tick();
  assert.deepEqual(calls, ['send:first', 'send:second']);
});

test('a stop while waiting on an approval rejects it first, then stops the run', async () => {
  const { runs, sessions, id, calls } = await setup();
  sessions.user(id, 'q', { attachments: [], checkpointId: null });
  sessions.emit(id, { type: 'run_start', threadId: id });
  sessions.emit(id, {
    type: 'interrupt',
    requests: [
      { call: { id: 'x', name: 'execute', args: {} }, allowed: ['approve'] },
      { call: { id: 'y', name: 'execute', args: {} }, allowed: ['approve'] }
    ]
  });
  sessions.emit(id, { type: 'run_end', threadId: id, reason: 'interrupted' });
  runs.stop(id);
  await tick();
  assert.deepEqual(calls, ['resume:reject,reject', 'stop']);
});

test('editing a huddle resumes the original tool with the chosen experts', async (context) => {
  const { runs, sessions, id, deps } = await setup();
  sessions.user(id, 'q', { attachments: [], checkpointId: null });
  sessions.emit(id, { type: 'run_start', threadId: id });
  const args = { goal: 'Check the price', hats: ['critic', 'finance', 'legal'], first_take: ['critic'] };
  sessions.emit(id, {
    type: 'interrupt',
    requests: [{ call: { id: 'h', name: 'huddle_start', args }, allowed: ['approve', 'edit', 'reject'] }]
  });
  sessions.emit(id, { type: 'run_end', threadId: id, reason: 'interrupted' });

  const edited = { ...args, hats: ['critic', 'finance'] };
  const resume = context.mock.method(deps.agent, 'resume');
  runs.resume(id, [{ type: 'edit', args: edited }]);
  await tick();
  assert.deepEqual(resume.mock.calls[0].arguments[1], [{ type: 'edit', editedAction: { name: 'huddle_start', args: edited } }]);
});

test('allowing the network for the chat is recorded before the run goes on; a plain approval or a rejection records nothing', async () => {
  const { runs, id, calls } = await setup();
  runs.resume(id, [{ type: 'approve' }]);
  runs.resume(id, [{ type: 'approve', scope: 'chat' }]);
  await tick();
  assert.deepEqual(calls, ['resume:approve', `network:${id}`, 'resume:approve']);
});

test('a stop while waiting on a question skips it first', async () => {
  const { runs, sessions, id, calls } = await setup();
  sessions.user(id, 'q', { attachments: [], checkpointId: null });
  sessions.emit(id, { type: 'run_start', threadId: id });
  sessions.emit(id, { type: 'ask', callId: 'c', questions: [] });
  sessions.emit(id, { type: 'run_end', threadId: id, reason: 'interrupted' });
  runs.stop(id);
  await tick();
  assert.deepEqual(calls, ['answer:skipped', 'stop']);
});

test('a stop with nothing waiting only stops', async () => {
  const { runs, id, calls } = await setup();
  runs.stop(id);
  assert.deepEqual(calls, ['stop']);
});

test('the first message gives the chat a written title right away without waiting for a reply, once', async () => {
  let finishSend!: () => void;
  const titleCalls: [string, string][] = [];
  const { runs, threads, id, deps } = await setup();
  deps.agent = {
    ...deps.agent,
    send: async (_o, _content, emit) => {
      emit({ type: 'run_start', threadId: id });
      await new Promise<void>((resolve) => {
        finishSend = resolve;
      });
      emit({ type: 'run_end', threadId: id, reason: 'done' });
    },
    title: async (_threadId, model, user) => {
      titleCalls.push([model, user]);

      return 'A written title';
    }
  };
  runs.start(id, 'help me plan a trip to Lisbon', []);
  await tick();
  await tick();
  assert.equal((await threads.list()).find((thread) => thread.id === id)?.title, 'A written title');
  assert.deepEqual(titleCalls, [['p:m', 'help me plan a trip to Lisbon']]);
  finishSend();
  await tick();
  runs.start(id, 'what about hotels?', []);
  await tick();
  assert.equal(titleCalls.length, 1);
});

test('a manual rename while title generation is in flight is not overwritten', async () => {
  let finishTitle!: (title: string | null) => void;
  const { runs, threads, id, deps } = await setup();
  deps.agent = {
    ...deps.agent,
    title: () =>
      new Promise<string | null>((resolve) => {
        finishTitle = resolve;
      })
  };
  runs.start(id, 'draft a launch email', []);
  await tick();
  await threads.rename(id, 'My own title');
  finishTitle('A written title');
  await tick();
  await tick();
  assert.equal((await threads.list()).find((thread) => thread.id === id)?.title, 'My own title');
});

test('title generation falls back to the chat model if the quick helper model fails', async () => {
  const models: string[] = [];
  const { runs, threads, id, settings, deps } = await setup();
  settings.helperFor = () => 'p:quick';
  deps.agent = {
    ...deps.agent,
    title: async (_threadId, model) => {
      models.push(model);

      return model === 'p:quick' ? null : 'Fallback title';
    }
  };
  runs.start(id, 'fix the login redirect bug', []);
  await tick();
  await tick();
  assert.deepEqual(models, ['p:quick', 'p:m']);
  assert.equal((await threads.list()).find((thread) => thread.id === id)?.title, 'Fallback title');
});

test('initial model selection is hidden, but later switches are noted before the message', async () => {
  const { runs, sessions, id, settings, threads } = await setup(undefined, 'p:old');
  runs.start(id, 'hello', []);
  await tick();
  assert.deepEqual(
    sessions.snapshot(id).state.blocks.map((block) => block.kind),
    ['user', 'text']
  );
  assert.equal(threads.cached(id)?.model, 'p:m');
  settings.activeModel = 'p:new';
  runs.start(id, 'hello again', []);
  await tick();
  assert.deepEqual(
    sessions
      .snapshot(id)
      .state.blocks.map((block) => block.kind)
      .slice(2, 4),
    ['model_change', 'user']
  );
});

test('a file the agent is about to write is remembered as it was', async () => {
  const { runs, id, snapshots } = await setup((_n, emit) => {
    emit({ type: 'run_start', threadId: id });
    emit({ type: 'tool_start', ns: [], call: { id: 'w', name: 'write_file', args: { file_path: 'notes.md' } } });
    emit({ type: 'run_end', threadId: id, reason: 'done' });
  });
  runs.start(id, 'write it', []);
  await tick();
  assert.deepEqual(snapshots, ['notes.md']);
});

test('a turn that changed files is saved with its message and ends with a changes summary', async () => {
  const { runs, sessions, id, deps, transcripts } = await setup();
  let count = 0;
  deps.snapshots = {
    track: async () => (++count === 1 ? 'a'.repeat(40) : 'b'.repeat(40)),
    diff: async () => ({ files: [{ path: 'x.txt', status: 'M', additions: 2, deletions: 0 }], additions: 2, deletions: 0, truncated: false })
  };
  runs.start(id, 'go');
  await tick();
  await tick();
  await tick();
  await tick();
  assert.deepEqual(
    (await transcripts.turnsFrom(id, 0)).map((turn) => [turn.start?.[0], turn.end?.[0]]),
    [['a', 'b']]
  );
  const last = sessions.snapshot(id).state.blocks.at(-1);
  assert.equal(last?.kind, 'changes');
});

test('a work turn that only added scratch files shows no summary, but still saves its snapshots', async () => {
  const { runs, sessions, id, deps, transcripts } = await setup();
  let count = 0;
  deps.snapshots = {
    track: async () => (++count === 1 ? 'a'.repeat(40) : 'b'.repeat(40)),
    diff: async () => ({ files: [{ path: 'x.txt', status: 'A', additions: 2, deletions: 0 }], additions: 2, deletions: 0, truncated: false })
  };
  runs.start(id, 'go');
  await tick();
  await tick();
  await tick();
  await tick();
  assert.deepEqual(
    (await transcripts.turnsFrom(id, 0)).map((turn) => [turn.start?.[0], turn.end?.[0]]),
    [['a', 'b']]
  );
  assert.notEqual(sessions.snapshot(id).state.blocks.at(-1)?.kind, 'changes');
});

test('a turn that changed nothing shows no summary', async () => {
  const { runs, sessions, id, deps } = await setup();
  deps.snapshots = { track: async () => 'c'.repeat(40), diff: async () => ({ files: [], additions: 0, deletions: 0, truncated: false }) };
  runs.start(id, 'go');
  await tick();
  await tick();
  await tick();
  await tick();
  assert.ok(!sessions.snapshot(id).state.blocks.some((block) => block.kind === 'changes'));
});

test('a chat runs with its own permission mode; one without follows the default in settings', async () => {
  const { runs, threads, id, permissions, settings } = await setup();
  settings.permissionMode = 'edits' as never;
  runs.start(id, 'one', []);
  await tick();
  await threads.setPermission(id, 'auto');
  runs.start(id, 'two', []);
  await tick();
  assert.deepEqual(permissions, ['edits', 'auto']);
  const other = (await threads.create(null, 'p:m', { title: 'x', projectId: null, parentId: null, workspaceId: null, mode: 'work', permission: 'ask' })).id;
  assert.equal((await threads.get(other))?.permission, 'ask');
  assert.equal((await threads.fork(id)).chat.permission, 'auto');
});

/** A run that stays under way until the test ends it. */
const hanging = (callIndex: number, emit: (e: AgentEvent) => void) => {
  emit({ type: 'run_start', threadId: 't' });
  if (callIndex > 1) {
    emit({ type: 'run_end', threadId: 't', reason: 'done' });
  }
};

async function busy() {
  const harness = await setup(hanging);
  harness.runs.start(harness.id, 'first', []);
  await tick();
  await tick();
  harness.sessions.enqueue(harness.id, 'second', []);
  harness.sessions.enqueue(harness.id, 'third', []);
  const [second, third] = harness.sessions.snapshot(harness.id).state.queue!.items;
  // The fake agent's stop only records the call: this is the run ending because of it.
  const stopped = () =>
    (harness.runs as unknown as { emitter: (id: string) => (e: AgentEvent) => void }).emitter(harness.id)({
      type: 'run_end',
      threadId: harness.id,
      reason: 'stopped'
    });
  const sent = () => harness.calls.filter((call) => call.startsWith('send:'));

  return { ...harness, second, third, stopped, sent };
}

test('a rejected send now leaves the live turn and its queue intact when the model is cleared', async () => {
  const harness = await busy();
  const ended: string[] = [];
  harness.deps.onTurnEnd = (id) => void ended.push(id);
  harness.settings.activeModel = '';
  const before = harness.sessions.snapshot(harness.id).state;
  assert.equal(harness.runs.sendNow(harness.id, harness.third.id), 'missingModel');
  await tick();
  assert.deepEqual(harness.sessions.snapshot(harness.id).state, before);
  assert.equal(before.status, 'running');
  assert.deepEqual(ended, []);
  assert.deepEqual(harness.calls, ['send:first']);
  harness.settings.activeModel = 'p:m';
  assert.equal(harness.runs.sendNow(harness.id, harness.third.id), 'sent');
  assert.ok(harness.calls.includes('stop'));
});

test('send now stops the run, sends that message, and the rest still follow', async () => {
  const harness = await busy();
  harness.runs.sendNow(harness.id, harness.third.id);
  assert.ok(harness.calls.includes('stop'));
  harness.stopped();
  for (let i = 0; i < 8; i++) {
    await tick();
  }

  assert.deepEqual(harness.sent(), ['send:first', 'send:third', 'send:second']);
});

test('stop after send now cancels it and pauses the queue', async () => {
  const harness = await busy();
  harness.runs.sendNow(harness.id, harness.third.id);
  harness.runs.stop(harness.id);
  harness.stopped();
  for (let i = 0; i < 4; i++) {
    await tick();
  }

  assert.deepEqual(harness.sent(), ['send:first']);
  assert.equal(harness.sessions.snapshot(harness.id).state.queue?.paused, true);
});

test('send now from a paused queue sends one message and leaves the others held', async () => {
  const harness = await busy();
  harness.runs.stop(harness.id);
  harness.stopped();
  for (let i = 0; i < 4; i++) {
    await tick();
  }

  harness.runs.sendNow(harness.id, harness.third.id);
  for (let i = 0; i < 8; i++) {
    await tick();
  }

  assert.deepEqual(harness.sent(), ['send:first', 'send:third']);
  const queue = harness.sessions.snapshot(harness.id).state.queue;
  assert.deepEqual(
    queue?.items.map((i) => i.text),
    ['second']
  );
  assert.equal(queue?.paused, true);
});

test('a stop while the message is still being prepared keeps the run from starting', async () => {
  const harness = await setup(hanging);
  harness.runs.start(harness.id, 'first', []);
  harness.runs.stop(harness.id);
  for (let i = 0; i < 4; i++) {
    await tick();
  }

  assert.ok(!harness.calls.some((call) => call.startsWith('send:')));
  assert.equal(harness.sessions.snapshot(harness.id).state.status, 'stopped');
});

test('an expert of a huddle takes no folder snapshots: its changes belong to the facilitator turn', async () => {
  const { runs, deps, id, calls } = await setup();
  let tracked = 0;
  deps.snapshots.track = async () => {
    tracked++;

    return null;
  };

  deps.hooks = { options: () => ({ role: { id: 'h', prompt: '', tools: [] }, permission: 'ask', sharesFolder: true }) };
  runs.start(id, 'hello', []);
  await tick();
  await tick();
  assert.deepEqual(calls, ['send:hello']);
  assert.equal(tracked, 0);
});

test("a hook that only adds to the prompt leaves the chat's snapshots on, and its notes join the message", async () => {
  const { runs, deps, id, calls } = await setup();
  let tracked = 0;
  deps.snapshots.track = async () => {
    tracked++;

    return null;
  };

  deps.hooks = { options: () => ({ promptExtra: 'more' }), notes: () => ['[note]'] };
  runs.start(id, 'hello', []);
  await tick();
  await tick();
  assert.deepEqual(calls, ['send:hello\n\n[note]']);
  assert.ok(tracked > 0);
});

test("a hook's permission cap tightens the run", async () => {
  const { runs, deps, id, threads, permissions } = await setup();
  await threads.setPermission(id, 'auto');
  deps.hooks = { options: () => ({ permissionCap: 'edits' }) };
  runs.start(id, 'hello', []);
  await tick();
  assert.deepEqual(permissions, ['edits']);
});

test('an ordinary chat still snapshots the folder before its run', async () => {
  const { runs, deps, id } = await setup();
  let tracked = 0;
  deps.snapshots.track = async () => {
    tracked++;

    return null;
  };

  runs.start(id, 'hello', []);
  await tick();
  await tick();
  assert.ok(tracked > 0);
});

test('a message that cannot be prepared ends the run with an error, and the chat is free again', async () => {
  const { runs, sessions, deps, id, calls } = await setup();
  deps.attachments.content = async () => {
    throw new Error('The file is gone.');
  };

  runs.start(id, 'hello', []);
  await tick();
  const st = sessions.snapshot(id).state;
  assert.equal(st.status, 'error');
  assert.equal(st.blocks.flatMap((block) => (block.kind === 'error' ? [block.message] : []))[0], 'The file is gone.');
  assert.equal(runs.isBusy(id), false);
  deps.attachments.content = async (content) => content;
  runs.start(id, 'again', []);
  await tick();
  assert.deepEqual(calls, ['send:again']);
});

test('a message stopped while it is prepared reports the stop only, even if the preparation then fails', async () => {
  const { runs, sessions, deps, id, calls } = await setup();
  let fail = (_e: Error) => {};
  deps.attachments.content = () => new Promise((_r, reject) => (fail = reject));
  runs.start(id, 'hello', []);
  runs.stop(id);
  fail(new Error('late'));
  await tick();
  assert.equal(sessions.snapshot(id).state.status, 'stopped');
  assert.deepEqual(calls, []);
});

test('finished jobs count as told only when the message goes out', async () => {
  const { runs, deps, id, calls } = await setup();
  let waiting = [{ id: 'j1', name: 'dev', status: 'exited', exitCode: 0 }];
  deps.jobs = { finished: () => waiting as never, markTold: (ids) => void (waiting = waiting.filter((j) => !ids.includes(j.id))) };
  const setTurnTrees = deps.transcripts.setTurnTrees;
  deps.snapshots.track = async () => 'a'.repeat(40);
  deps.transcripts.setTurnTrees = () => {
    throw new Error('disk full');
  };

  runs.start(id, 'one', []);
  await tick();
  await tick();
  assert.equal(waiting.length, 1);
  deps.transcripts.setTurnTrees = setTurnTrees;
  runs.start(id, 'two', []);
  await tick();
  await tick();
  assert.equal(waiting.length, 0);
  assert.match(calls[0], /^send:two\n\n\[Mempengy\] Background jobs finished .*j1 "dev" exited/);
});

test('every tool that edits a file has it remembered as it was', async () => {
  const { runs, id, snapshots } = await setup((_n, emit) => {
    emit({ type: 'run_start', threadId: 't' });
    emit({ type: 'tool_start', ns: [], call: { id: '1', name: 'write_file', args: { file_path: '/a.txt' } } });
    emit({ type: 'tool_start', ns: [], call: { id: '2', name: 'edit_file', args: { file_path: '/b.txt' } } });
    emit({ type: 'tool_start', ns: [], call: { id: '3', name: 'multi_edit', args: { path: 'c.txt', edits: [] } } });
    emit({ type: 'tool_start', ns: [], call: { id: '4', name: 'read_file', args: { file_path: '/d.txt' } } });
    emit({ type: 'run_end', threadId: 't', reason: 'done' });
  });
  runs.start(id, 'go', []);
  await tick();
  assert.deepEqual(snapshots, ['/a.txt', '/b.txt', 'c.txt']);
});

test('a message for a sub-agent waits for it alone, and can be sent to the chat if it never arrives', async () => {
  const { runs, sessions, id, calls } = await setup((turn, emit) => {
    emit({ type: 'run_start', threadId: 't' });
    if (turn === 1) {
      emit({ type: 'tool_start', ns: [], call: { id: 'task-1', name: 'task', args: {} } });

      return;
    }

    emit({ type: 'run_end', threadId: 't', reason: 'done' });
  });
  assert.equal(runs.messageSubagent(id, 'task-1', 'too early'), false);
  runs.start(id, 'first', []);
  await tick();
  assert.equal(runs.messageSubagent(id, 'other', 'no such helper'), false);
  assert.equal(runs.messageSubagent(id, 'task-1', 'look here'), true);

  runs.stop(id);
  sessions.emit(id, { type: 'run_end', threadId: id, reason: 'stopped' });
  const held = sessions.snapshot(id).state.queue!;
  assert.deepEqual(
    held.items.map((item) => [item.text, item.to]),
    [['look here', 'task-1']]
  );
  assert.equal(held.paused, false, 'it is not the chat that has something waiting');
  assert.equal(runs.messageSubagent(id, 'task-1', 'too late'), false);

  runs.releaseToChat(id, held.items[0].id);
  await tick();
  assert.deepEqual(calls, ['send:first', 'stop', 'send:look here']);
  assert.equal(sessions.snapshot(id).state.queue?.items.length, 0);
});

test('with Orchestrator on a code chat runs on Design, and a work chat or a feature with its own model does not', async () => {
  const seen: { model?: string; isOrchestrated?: boolean }[] = [];
  const { deps, threads, settings } = await setup();
  settings.orchestrator = { isOn: true, design: 'p:design', build: 'p:build', explore: '' };
  const hooked: { model?: string } = {};
  const agent = { ...deps.agent, send: async (options: { model: string; isOrchestrated?: boolean }) => void seen.push(options) };
  const runs = new RunCoordinator({ ...deps, agent: agent as unknown as RunDeps['agent'], hooks: { options: () => hooked } });
  const code = (await threads.create(null, 'p:m', { mode: 'code' })).id;
  runs.start(code, 'go', []);
  await tick();
  runs.start((await threads.create(null, 'p:m')).id, 'go', []);
  await tick();
  hooked.model = 'p:hat';
  runs.start((await threads.create(null, 'p:m', { mode: 'code' })).id, 'go', []);
  await tick();
  assert.deepEqual(
    seen.map(({ model, isOrchestrated }) => [model, isOrchestrated]),
    [
      ['p:design', true],
      ['p:m', false],
      ['p:hat', false]
    ]
  );
});

for (const [what, breakIt] of [
  ['the folder of the chat is gone', (deps: RunDeps) => (deps.projects.rootOf = async () => assert.fail('The folder is gone.'))],
  ['the files of the message cannot be read', (deps: RunDeps) => (deps.attachments.resolve = async () => assert.fail('The file is gone.'))]
] as const) {
  test(`a chat takes a new message after a run that could not start because ${what}`, async () => {
    const { runs, sessions, id, calls, deps } = await setup();
    const { rootOf } = deps.projects;
    const { resolve } = deps.attachments;
    breakIt(deps);
    runs.start(id, 'first', []);
    await tick();
    assert.equal(sessions.snapshot(id).state.status, 'error');
    assert.equal(runs.isBusy(id), false);
    assert.deepEqual(calls, []);

    deps.projects.rootOf = rootOf;
    deps.attachments.resolve = resolve;
    runs.start(id, 'second', []);
    await tick();
    assert.deepEqual(calls, ['send:second']);
  });
}

for (const next of ['message', 'compaction'] as const) {
  test(`what a turn changed is saved when a ${next} follows while it is still being recorded`, async () => {
    const { deps, transcripts, sessions, id, appDb } = await setup();
    const leases = new RunLeases(appDb, { holderId: 'this-server' });
    // Each run takes the chat's lease, as the agent does: the writes of the run before it are refused from then on.
    const run = async (emit: (e: AgentEvent) => void) => {
      const held = await leases.hold(id, () => undefined);
      await runWithLease(held, async () => {
        emit({ type: 'run_start', threadId: id });
        emit({ type: 'run_end', threadId: id, reason: 'done' });
      });
      await held.release();
    };

    let finishDiff = () => {};
    const diffing = new Promise<void>((resolve) => {
      finishDiff = resolve;
    });
    let trees = 0;
    let diffs = 0;

    deps.agent.send = async (_options, _content, emit) => run(emit);
    deps.agent.compact = async (_options, emit) => run(emit);
    deps.projects.foldersOf = async () => ({ folders: ['/tmp/added'], missing: [], readOnly: false });
    deps.snapshots.track = async () => `tree-${++trees}`;
    deps.snapshots.diff = async () => {
      if (++diffs === 1) {
        await diffing;
      }

      return { files: [{ path: 'notes.md', status: 'M', additions: 1, deletions: 0 }], additions: 1, deletions: 0, truncated: false };
    };

    const runs = new RunCoordinator(deps);

    runs.start(id, 'first', []);
    await eventually(() => diffs === 1);
    if (next === 'message') {
      runs.start(id, 'second', []);
    } else {
      runs.compact(id);
    }

    await new Promise((resolve) => setTimeout(resolve, 30));
    finishDiff();
    await eventually(() => !runs.hasPendingWork() && sessions.snapshot(id).state.status === 'idle');
    await sessions.flush();

    const items = await transcripts.load(id);
    const kinds = items.map((item) => (item.kind === 'event' ? item.event.type : item.kind));
    assert.ok(kinds.includes('turn_changes'), kinds.join(', '));
    if (next === 'message') {
      assert.ok(kinds.indexOf('turn_changes') < kinds.lastIndexOf('user'), 'the changes stand with their own turn');
    }
  });
}
