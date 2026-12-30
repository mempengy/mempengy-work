import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk, HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentService } from '@mempengy/core/agent/service';
import { openTestDb } from '../support/db-fixture';
import { editTools } from '@mempengy/core/agent/tools/edit-tools';
import { verificationForCurrentFiles, verificationMiddleware, verificationRequestId } from '@mempengy/core/agent/verification/verification-middleware';
import type { VerificationEvent } from '@mempengy/core/agent/verification/verification';
import { verificationFor } from '@mempengy/core/agent/verification/verification';
import { planGuard } from '@mempengy/core/agent/plan-mode';
import { saverOn, addChats, forkState, rewindState } from '../support/stores';

type Middleware = {
  wrapToolCall: (request: unknown, handler: (request?: unknown) => Promise<unknown>) => Promise<unknown>;
};

class Scripted extends BaseChatModel {
  private step = 0;
  constructor(
    private readonly chunks: ConstructorParameters<typeof AIMessageChunk>[0][][],
    private readonly beforeStep?: (step: number) => void
  ) {
    super({});
  }

  _llmType() {
    return 'verification-test';
  }

  bindTools() {
    return this;
  }

  async _generate(): Promise<ChatResult> {
    const step = this.step++;
    this.beforeStep?.(step);
    const message = new AIMessageChunk(this.chunks[Math.min(step, this.chunks.length - 1)][0]);

    return { generations: [{ message, text: message.text }] };
  }

  async *_streamResponseChunks(_messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
    const step = this.step++;
    this.beforeStep?.(step);
    for (const chunk of this.chunks[Math.min(step, this.chunks.length - 1)]) {
      const message = new AIMessageChunk(chunk);
      yield new ChatGenerationChunk({ text: message.text, message });
    }
  }
}

function fixture() {
  let revision: string | null = 'A';
  const tracks: string[] = [];
  const snapshots = {
    async track(root: string) {
      tracks.push(root);

      return revision;
    },
    async diff(_root: string, _before: string, _after: string) {
      return { files: [{ path: 'src/file.ts', status: 'M' as const, additions: 1, deletions: 1 }], additions: 1, deletions: 1, truncated: false };
    }
  };
  const middleware = verificationMiddleware(snapshots as never) as unknown as Middleware;
  const messages = [new HumanMessage({ id: 'user-1', content: 'Please update the file.' })];
  const request = (name: string, args: Record<string, unknown> = {}, id = 'call-1', allMessages: BaseMessage[] = messages) => ({
    toolCall: { id, name, args },
    messages: allMessages,
    runtime: { configurable: { workspace: '/work', folders: ['/added'], checkpoint_ns: 'lead', thread_id: 'T' } }
  });

  return { middleware, request, snapshots, messages, setRevision: (next: string | null) => (revision = next), tracks };
}

const eventsOf = (message: ToolMessage): VerificationEvent[] => (message.additional_kwargs?.verificationEvents as VerificationEvent[]) ?? [];

test('successful edits record only their post-edit revision, preserving user changes in the pre-edit baseline', async () => {
  const testCase = fixture();
  testCase.setRevision('user-baseline-A');
  const result = (await testCase.middleware.wrapToolCall(testCase.request('edit_file', { file_path: '/src/file.ts' }), async () => {
    testCase.setRevision('model-edit-B');

    return new ToolMessage({ content: 'edited', tool_call_id: 'call-1', name: 'edit_file', additional_kwargs: { kept: true } });
  })) as ToolMessage;
  const [event] = eventsOf(result);
  assert.equal(event.kind, 'changed');
  if (event.kind === 'changed') {
    assert.equal(event.revision, 'model-edit-B');
    assert.deepEqual(event.paths, ['src/file.ts']);
    assert.equal(event.root, '/work');
  }

  assert.equal(result.additional_kwargs.kept, true);
  assert.equal(result.tool_call_id, 'call-1');
  assert.equal(result.content, 'edited');
});

test('stable check revisions are recorded and a changed revision is uncertain', async () => {
  const stable = fixture();
  const report = { root: '/work', scope: 'all', unmatched: [], rows: [{ id: 'configured:0', name: 'test', status: 'passed', exitCode: 0 }] };
  const passed = (await stable.middleware.wrapToolCall(stable.request('run_checks'), async () => {
    const message = new ToolMessage({ content: 'Checks passed.', tool_call_id: 'call-1', name: 'run_checks', additional_kwargs: { preserved: 7 } });
    Object.assign(message, { artifact: { checkReport: report } });

    return message;
  })) as ToolMessage;
  const checkedEvent = eventsOf(passed)[0];
  assert.equal(checkedEvent.kind, 'checked');
  if (checkedEvent.kind === 'checked') {
    assert.equal(checkedEvent.revision, 'A');
  }

  assert.equal(passed.additional_kwargs.preserved, 7);

  const changed = fixture();
  const stale = (await changed.middleware.wrapToolCall(changed.request('run_checks'), async () => {
    changed.setRevision('B');
    const message = new ToolMessage({ content: 'Check completed, then files changed.', tool_call_id: 'call-1', name: 'run_checks' });
    Object.assign(message, { artifact: { checkReport: report } });

    return message;
  })) as ToolMessage;
  const recorded = eventsOf(stale);
  assert.equal(recorded[0].kind, 'checked');
  assert.equal(recorded[0].kind === 'checked' ? recorded[0].revision : 'not-checked', null);
  assert.equal(recorded[1].kind, 'uncertain');
});

test('failed writes earn no edit evidence and a denied write never reaches the tool', async () => {
  const failed = fixture();
  let executionCount = 0;
  const error = (await failed.middleware.wrapToolCall(failed.request('write_file'), async () => {
    executionCount++;

    return new ToolMessage({ content: 'denied', tool_call_id: 'call-1', status: 'error' });
  })) as ToolMessage;
  assert.equal(executionCount, 1);
  assert.deepEqual(eventsOf(error), []);

  const guard = planGuard(() => true) as unknown as {
    wrapToolCall: (request: unknown, handler: () => Promise<ToolMessage>) => Promise<ToolMessage>;
  };
  const request = failed.request('write_file', { file_path: 'src/file.ts' });
  const denied = await guard.wrapToolCall(request, async () => {
    executionCount++;

    return (await failed.middleware.wrapToolCall(request, async () => new ToolMessage({ content: 'unreachable', tool_call_id: 'call-1' }))) as ToolMessage;
  });
  assert.equal(denied.status, 'error');
  assert.equal(executionCount, 1);

  const noSnapshot = fixture();
  noSnapshot.setRevision(null);
  const result = (await noSnapshot.middleware.wrapToolCall(noSnapshot.request('write_file', { file_path: 'src/file.ts' }), async () => {
    noSnapshot.setRevision('B');

    return new ToolMessage({ content: 'written', tool_call_id: 'call-1' });
  })) as ToolMessage;
  assert.equal(eventsOf(result)[0].kind, 'uncertain');
});

test('added-root writes and checks use the exact runtime root', async () => {
  const testCase = fixture();
  const edited = (await testCase.middleware.wrapToolCall(testCase.request('edit_file', { file_path: '/added/src/file.ts' }), async () => {
    testCase.setRevision('B');

    return new ToolMessage({ content: 'edited', tool_call_id: 'call-1' });
  })) as ToolMessage;
  const editEvent = eventsOf(edited)[0];
  assert.equal(editEvent.kind, 'changed');
  if (editEvent.kind === 'changed') {
    assert.equal(editEvent.root, '/added');
    assert.deepEqual(editEvent.paths, ['src/file.ts']);
  }

  const checked = (await testCase.middleware.wrapToolCall(testCase.request('run_checks', { folder: '/added' }, 'call-2'), async () => {
    const message = new ToolMessage({ content: 'Checks passed.', tool_call_id: 'call-2' });
    Object.assign(message, {
      artifact: { checkReport: { root: '/added', scope: 'all', unmatched: [], rows: [{ id: 'detected:0', name: 'test', status: 'passed', exitCode: 0 }] } }
    });

    return message;
  })) as ToolMessage;
  const checkEvent = eventsOf(checked)[0];
  assert.equal(checkEvent.kind, 'checked');
  if (checkEvent.kind === 'checked') {
    assert.equal(checkEvent.root, '/added');
    assert.equal(checkEvent.revision, 'B');
  }
});

test('event metadata works inside Command-style updates and request ids skip steering and compaction', async () => {
  const testCase = fixture();
  const steered = new HumanMessage({ id: 'steered', content: 'do something else', additional_kwargs: { steered: true } });
  const compact = new HumanMessage({ id: 'compact', content: '[Mempengy] Do not use tools.' });
  assert.equal(verificationRequestId([...testCase.messages, steered, compact]), 'user-1');
  const wrapped = await testCase.middleware.wrapToolCall(testCase.request('edit_file', { file_path: 'src/file.ts' }), async () => {
    testCase.setRevision('B');

    return { update: { messages: [new ToolMessage({ content: 'edited', tool_call_id: 'call-1', additional_kwargs: { existing: 'yes' } })] } };
  });
  const wrappedMessage = (wrapped as { update: { messages: ToolMessage[] } }).update.messages[0];
  assert.equal(wrappedMessage.additional_kwargs.existing, 'yes');
  assert.equal(eventsOf(wrappedMessage)[0].requestId, 'user-1');
});

test('Work tool results do not receive verification metadata or snapshot scans', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'verification-work-'));
  const appDb = openTestDb().appDb;
  await addChats(appDb, 'work-verification');
  const checkpointer = saverOn(appDb);
  let snapshotCalls = 0;
  const model = new Scripted([
    [{ content: '', tool_call_chunks: [{ id: 'write-1', name: 'write_file', args: JSON.stringify({ file_path: 'src/file.ts', content: 'ok' }), index: 0 }] }],
    [{ content: 'done' }]
  ]);
  const service = new AgentService({
    checkpointer,
    resolveModel: () => model,
    snapshots: {
      async track() {
        snapshotCalls++;

        return 'A';
      },
      async diff() {
        snapshotCalls++;

        return { files: [], additions: 0, deletions: 0, truncated: false };
      }
    } as never
  });
  const runEvents: Array<{ type: string; message?: string }> = [];
  await service.send({ threadId: 'work-verification', workspace, model: 'scripted', permission: 'auto' }, 'Write the file.', (event) => {
    if (event.type === 'error') {
      runEvents.push({ type: event.type, message: event.message });
    }
  });
  const built = [
    ...(
      service as unknown as { agents: Map<string, { agent: { getState(config: unknown): Promise<{ values: { messages: ToolMessage[] } }> } }> }
    ).agents.values()
  ][0];
  assert.ok(built, runEvents.map((event) => event.message).join('\n') || 'work agent was not built');
  const state = await built.agent.getState({ configurable: { thread_id: 'work-verification' } });
  const message = (state.values.messages as ToolMessage[]).find((entry) => ToolMessage.isInstance(entry));
  assert.ok(message);
  assert.equal(message.additional_kwargs.verificationEvents, undefined);
  assert.equal(snapshotCalls, 0);
});

test('a shell command records only observed file changes and never grants full check coverage', async () => {
  const testCase = fixture();
  const shell = (artifact: object) => {
    const message = new ToolMessage({ content: 'All tests pass!', tool_call_id: 'call-1', name: 'bash' });
    Object.assign(message, { artifact });

    return message;
  };

  const shellRequest = testCase.request('bash', { command: 'echo tests pass' });
  shellRequest.runtime.configurable.folders = [];
  const changed = (await testCase.middleware.wrapToolCall(shellRequest, async () => {
    testCase.setRevision('B');

    return shell({ shellOutcome: { exitCode: 0, truncated: false, cancelled: false, executed: true, unsandboxed: false } });
  })) as ToolMessage;
  assert.equal(eventsOf(changed).length, 1);
  assert.equal(eventsOf(changed)[0].kind, 'changed');
  assert.equal(
    eventsOf(changed).some((event) => event.kind === 'checked'),
    false
  );
  assert.deepEqual(changed.artifact, {
    shellOutcome: { exitCode: 0, truncated: false, cancelled: false, executed: true, unsandboxed: false }
  });

  const noChange = fixture();
  const completed = (await noChange.middleware.wrapToolCall(noChange.request('bash', { command: 'npm test' }), async () =>
    shell({ shellOutcome: { exitCode: 0, truncated: false, cancelled: false, executed: true, unsandboxed: false } })
  )) as ToolMessage;
  assert.deepEqual(eventsOf(completed), [], 'a successful shell command does not certify project checks');
});

test('background jobs retain their request and starting revision; terminal output stays historical', async () => {
  const testCase = fixture();
  const startMessage = (await testCase.middleware.wrapToolCall(testCase.request('bash_start', { command: 'npm test' }), async () => {
    const message = new ToolMessage({ content: 'Started job j1.', tool_call_id: 'call-1', name: 'bash_start' });
    Object.assign(message, { artifact: { jobStart: { id: 'j1', status: 'running', exitCode: null, startedAt: 1, endedAt: null } } });

    return message;
  })) as ToolMessage;
  const start = startMessage.additional_kwargs.jobEvidence as Array<Record<string, unknown>>;
  assert.equal(start[0].jobId, 'j1');
  assert.equal(start[0].requestId, 'user-1');
  assert.equal(start[0].startingRevision, 'A');

  testCase.setRevision('B');
  const currentUser = new HumanMessage({ id: 'user-2', content: 'What finished?' });
  const terminal = (await testCase.middleware.wrapToolCall(
    testCase.request('bash_status', { job_id: 'j1' }, 'call-2', [...testCase.messages, startMessage, currentUser]),
    async () => {
      const message = new ToolMessage({ content: 'j1 exited (exit 0)', tool_call_id: 'call-2', name: 'bash_status' });
      Object.assign(message, { artifact: { jobStatus: { id: 'j1', status: 'exited', exitCode: 0, startedAt: 1, endedAt: 2 } } });

      return message;
    }
  )) as ToolMessage;
  const terminalEvidence = terminal.additional_kwargs.jobEvidence as Array<Record<string, unknown>>;
  assert.equal(terminalEvidence[0].requestId, 'user-1');
  assert.equal(terminalEvidence[0].observedRequestId, 'user-2');
  assert.equal(terminalEvidence[0].status, 'exited');
  assert.equal(
    eventsOf(terminal).some((event) => event.kind === 'checked'),
    false
  );
  assert.equal(eventsOf(terminal)[0].kind, 'changed');
});

test('an unrelated or still-running background job cannot satisfy a check', async () => {
  const testCase = fixture();
  const runningMessage = (await testCase.middleware.wrapToolCall(testCase.request('bash_status', { job_id: 'foreign' }), async () => {
    const message = new ToolMessage({ content: 'foreign running', tool_call_id: 'call-1', name: 'bash_status' });
    Object.assign(message, { artifact: { jobStatus: { id: 'foreign', status: 'running', exitCode: null, startedAt: 1, endedAt: null } } });

    return message;
  })) as ToolMessage;
  const evidence = runningMessage.additional_kwargs.jobEvidence as Array<Record<string, unknown>>;
  assert.equal(evidence[0].tracked, false);
  assert.deepEqual(eventsOf(runningMessage), []);
});

test('killed and lost jobs remain incomplete and cannot certify checks', async () => {
  const killedCase = fixture();
  const started = (await killedCase.middleware.wrapToolCall(killedCase.request('bash_start', { command: 'npm test' }), async () => {
    const message = new ToolMessage({ content: 'Started job j-killed.', tool_call_id: 'call-1', name: 'bash_start' });
    Object.assign(message, { artifact: { jobStart: { id: 'j-killed', status: 'running', exitCode: null, startedAt: 1, endedAt: null } } });

    return message;
  })) as ToolMessage;
  const killed = (await killedCase.middleware.wrapToolCall(
    killedCase.request('bash_status', { job_id: 'j-killed' }, 'call-2', [...killedCase.messages, started]),
    async () => {
      const message = new ToolMessage({ content: 'j-killed killed', tool_call_id: 'call-2', name: 'bash_status' });
      Object.assign(message, { artifact: { jobStatus: { id: 'j-killed', status: 'killed', exitCode: null, startedAt: 1, endedAt: 2 } } });

      return message;
    }
  )) as ToolMessage;
  const killedEvidence = killed.additional_kwargs.jobEvidence as Array<Record<string, unknown>>;
  assert.equal(killedEvidence[0].status, 'killed');
  assert.deepEqual(eventsOf(killed), []);

  const lostCase = fixture();
  const lostStart = (await lostCase.middleware.wrapToolCall(lostCase.request('bash_start', { command: 'npm test' }), async () => {
    const message = new ToolMessage({ content: 'Started job j-lost.', tool_call_id: 'call-1', name: 'bash_start' });
    Object.assign(message, { artifact: { jobStart: { id: 'j-lost', status: 'running', exitCode: null, startedAt: 1, endedAt: null } } });

    return message;
  })) as ToolMessage;
  const lost = (await lostCase.middleware.wrapToolCall(
    lostCase.request('bash_status', { job_id: 'j-lost' }, 'call-2', [...lostCase.messages, lostStart]),
    async () => new ToolMessage({ content: 'Error: No such job in this chat.', tool_call_id: 'call-2', name: 'bash_status', status: 'error' })
  )) as ToolMessage;
  const lostEvidence = lost.additional_kwargs.jobEvidence as Array<Record<string, unknown>>;
  assert.equal(lostEvidence[0].status, 'lost');
  assert.equal(eventsOf(lost)[0].kind, 'uncertain');
  assert.equal(
    eventsOf(lost).some((event) => event.kind === 'checked'),
    false
  );
});

test('checkpoint restart, fork, and rewind restore only events before the selected checkpoint', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'verification-replay-'));
  mkdirSync(join(workspace, 'src'), { recursive: true });
  writeFileSync(join(workspace, 'src', 'one.ts'), 'old');
  writeFileSync(join(workspace, 'src', 'two.ts'), 'old');
  let snapshotCount = 0;
  let diffCount = 0;
  let checkpointBetween: string | null = null;
  const snapshots = {
    async track(root: string) {
      assert.equal(root, workspace);

      return String(snapshotCount++);
    },
    async diff(_root: string, before: string, after: string) {
      assert.notEqual(before, after);
      const path = diffCount++ === 0 ? 'src/one.ts' : 'src/two.ts';

      return {
        files: [{ path, status: 'M' as const, additions: 1, deletions: 1 }],
        additions: 1,
        deletions: 1,
        truncated: false
      };
    }
  };
  const callTool = (id: string, name: string, args: Record<string, unknown>) => ({
    content: '',
    tool_call_chunks: [{ id, name, args: JSON.stringify(args), index: 0 }]
  });
  const db = openTestDb().appDb;
  const firstSaver = saverOn(db);
  const firstThread = 'verification-source';
  await addChats(db, firstThread);
  const firstModel = new Scripted(
    [
      [callTool('read-one', 'read_file', { file_path: '/src/one.ts' })],
      [callTool('read-two', 'read_file', { file_path: '/src/two.ts' })],
      [callTool('write-one', 'multi_edit', { path: '/src/one.ts', edits: [{ old_string: 'old', new_string: 'new-one' }] })],
      [callTool('write-two', 'multi_edit', { path: '/src/two.ts', edits: [{ old_string: 'old', new_string: 'new-two' }] })],
      [{ content: 'Done.' }]
    ],
    (step) => {
      if (step === 3) {
        void firstSaver.latestCheckpointId(firstThread).then((latest) => (checkpointBetween = latest));
      }
    }
  );
  const firstService = new AgentService({
    checkpointer: firstSaver,
    resolveModel: () => firstModel,
    tools: () => editTools(),
    snapshots: snapshots as never
  });
  const options = { threadId: firstThread, workspace, model: 'scripted', permission: 'auto' as const, mode: 'code' as const };
  const runOutput: string[] = [];
  await firstService.send(options, 'Make two edits.', (event) => {
    if (event.type === 'error') {
      runOutput.push(`error:${event.message}`);
    } else if (event.type === 'tool_end') {
      runOutput.push(`${event.name}:${event.error ? 'error' : 'ok'}:${event.output}`);
    }
  });
  assert.ok(checkpointBetween, 'checkpoint was recorded between tool results');

  const readMessages = async (service: AgentService, threadId: string): Promise<BaseMessage[]> => {
    const built = [
      ...(
        service as unknown as { agents: Map<string, { agent: { getState(config: unknown): Promise<{ values: { messages: BaseMessage[] } }> } }> }
      ).agents.values()
    ][0];
    assert.ok(built, `service built an agent for ${threadId}`);
    const state = await built.agent.getState({ configurable: { thread_id: threadId } });

    return state.values.messages;
  };

  const persistedEvents = (messages: BaseMessage[]) =>
    messages
      .filter((message): message is ToolMessage => ToolMessage.isInstance(message))
      .flatMap((message) => (message.additional_kwargs.verificationEvents as VerificationEvent[] | undefined) ?? []);

  const originalHistory = await readMessages(firstService, firstThread);
  assert.equal(
    persistedEvents(originalHistory).filter((event) => event.kind === 'changed').length,
    2,
    `${runOutput.join('\n')}\n${originalHistory
      .filter((message) => ToolMessage.isInstance(message))
      .map((message) => `${message.tool_call_id}:${JSON.stringify(message.additional_kwargs)}`)
      .join('\n')}`
  );
  assert.equal(verificationFor(originalHistory).roots.get(workspace)?.paths.length, 2);

  const restartedService = new AgentService({
    checkpointer: saverOn(db),
    resolveModel: () => new Scripted([[{ content: 'Acknowledged.' }]]),
    tools: () => editTools(),
    snapshots: snapshots as never
  });
  await restartedService.send({ ...options, threadId: firstThread }, 'Continue after restart.', () => {});
  const restartedHistory = await readMessages(restartedService, firstThread);
  assert.equal(persistedEvents(restartedHistory).filter((event) => event.kind === 'changed').length, 2);
  assert.equal(verificationFor(restartedHistory).roots.size, 0, 'the new user request does not inherit old evidence');

  const forkThread = await forkState(db, firstThread, checkpointBetween!);
  await restartedService.send({ ...options, threadId: forkThread }, 'Continue on the fork.', () => {});
  const forkHistory = await readMessages(restartedService, forkThread);
  const forkChanges = persistedEvents(forkHistory).filter((event) => event.kind === 'changed');
  assert.equal(forkChanges.length, 1);
  assert.deepEqual(forkChanges[0].kind === 'changed' ? forkChanges[0].paths : [], ['src/one.ts']);

  await rewindState(db, firstThread, checkpointBetween);
  restartedService.forget(firstThread);
  await restartedService.send({ ...options, threadId: firstThread }, 'Continue after rewind.', () => {});
  const rewoundHistory = await readMessages(restartedService, firstThread);
  const rewoundChanges = persistedEvents(rewoundHistory).filter((event) => event.kind === 'changed');
  assert.equal(rewoundChanges.length, 1);
  assert.deepEqual(rewoundChanges[0].kind === 'changed' ? rewoundChanges[0].paths : [], ['src/one.ts']);
});

test('an approval resume keeps the active request identity and writes its evidence to the checkpoint', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'verification-resume-'));
  mkdirSync(join(workspace, 'src'), { recursive: true });
  writeFileSync(join(workspace, 'src', 'one.ts'), 'old');
  const snapshots = {
    async track(root: string) {
      return readFileSync(join(root, 'src', 'one.ts'), 'utf8');
    },
    async diff() {
      return { files: [{ path: 'src/one.ts', status: 'M' as const, additions: 1, deletions: 1 }], additions: 1, deletions: 1, truncated: false };
    }
  };
  const model = new Scripted([
    [{ content: '', tool_call_chunks: [{ id: 'read-one', name: 'read_file', args: JSON.stringify({ file_path: '/src/one.ts' }), index: 0 }] }],
    [
      {
        content: '',
        tool_call_chunks: [
          { id: 'write-one', name: 'multi_edit', args: JSON.stringify({ path: '/src/one.ts', edits: [{ old_string: 'old', new_string: 'new' }] }), index: 0 }
        ]
      }
    ],
    [{ content: 'Done.' }]
  ]);
  const threadId = 'verification-resume';
  const appDb = openTestDb().appDb;
  await addChats(appDb, threadId);
  const service = new AgentService({
    checkpointer: saverOn(appDb),
    resolveModel: () => model,
    tools: () => editTools(),
    snapshots: snapshots as never
  });
  const options = { threadId, workspace, model: 'scripted', permission: 'ask' as const, mode: 'code' as const };
  const startedEvents: string[] = [];
  await service.send(options, 'Edit the file.', (event) => {
    startedEvents.push(event.type);
  });
  assert.ok(startedEvents.includes('ask') || startedEvents.includes('interrupt'));
  assert.equal(readFileSync(join(workspace, 'src', 'one.ts'), 'utf8'), 'old');

  await service.resume(options, [{ type: 'approve' }], () => {});
  assert.equal(readFileSync(join(workspace, 'src', 'one.ts'), 'utf8'), 'new');
  const built = [
    ...(
      service as unknown as { agents: Map<string, { agent: { getState(config: unknown): Promise<{ values: { messages: BaseMessage[] } }> } }> }
    ).agents.values()
  ][0];
  assert.ok(built);
  const state = await built.agent.getState({ configurable: { thread_id: threadId } });
  const messages = state.values.messages;
  const changes = messages
    .filter((message): message is ToolMessage => ToolMessage.isInstance(message))
    .flatMap((message) => (message.additional_kwargs.verificationEvents as VerificationEvent[] | undefined) ?? [])
    .filter((event) => event.kind === 'changed');
  assert.equal(changes.length, 1);
  assert.equal(changes[0].requestId, verificationRequestId(messages));
});

test('persisted checks are invalidated against a changed disk revision after restoration', async () => {
  const messages = [
    new HumanMessage({ id: 'request-a', content: 'Change then check.' }),
    new AIMessage({ content: '', tool_calls: [{ id: 'change-0', name: 'write_file', args: {} }] }),
    new ToolMessage({
      content: 'Written.',
      name: 'write_file',
      tool_call_id: 'change-0',
      additional_kwargs: {
        verificationEvents: [
          {
            version: 1,
            kind: 'changed',
            requestId: 'request-a',
            namespace: 'lead',
            toolCallId: 'change-0',
            ordinal: 0,
            root: '/work',
            paths: ['src/one.ts'],
            revision: 'A'
          }
        ]
      }
    }),
    new AIMessage({ content: '', tool_calls: [{ id: 'check-0', name: 'run_checks', args: {} }] }),
    new ToolMessage({
      content: 'Passed.',
      name: 'run_checks',
      tool_call_id: 'check-0',
      additional_kwargs: {
        verificationEvents: [
          {
            version: 1,
            kind: 'checked',
            requestId: 'request-a',
            namespace: 'lead',
            toolCallId: 'check-0',
            ordinal: 0,
            root: '/work',
            revision: 'A',
            scope: 'all',
            unmatched: [],
            rows: [{ id: 'unit', name: 'unit', status: 'passed', exitCode: 0 }]
          }
        ]
      }
    })
  ];
  const state = await verificationForCurrentFiles(messages, {
    track: async () => 'B',
    diff: async () => ({ files: [], additions: 0, deletions: 0, truncated: false })
  });
  assert.equal(state.roots.get('/work')?.checks.size, 0);
  assert.equal(state.roots.get('/work')?.historicalChecks.length, 1);
  assert.equal(state.roots.get('/work')?.uncertain, true);
});
