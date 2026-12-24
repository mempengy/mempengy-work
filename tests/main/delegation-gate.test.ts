import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteSaver } from '../../src/main/agent/checkpointer';
import { AgentService, type AgentDeps } from '../../src/main/agent/service';
import { memoryDatabase } from '../../src/main/agent/agent-deps';
import { LocalUnsandboxedProvider } from '../../src/main/sandbox/local';
import { SnapshotStore } from '../../src/main/snapshots';
import { UsageStore } from '../../src/main/usage';
import { applyEvent, emptyState } from '../../src/shared/transcript';
import type { AgentEvent, RunOptions } from '../../src/shared/events';

type Chunk = ConstructorParameters<typeof AIMessageChunk>[0];
type Step = Chunk | Error | (() => Promise<Chunk>);

const calls = (...list: [string, string, object][]): Chunk => ({
  content: '',
  tool_call_chunks: list.map(([id, name, args], index) => ({ id, name, args: JSON.stringify(args), index }))
});
const task = (id: string, helper = 'builder'): [string, string, object] => [id, 'task', { description: 'write new.txt', subagent_type: helper }];
const write = (id = 'w1', path = '/new.txt'): Chunk => calls([id, 'write_file', { file_path: path, content: 'hi' }]);

class Scripted extends BaseChatModel {
  seen: string[] = [];
  constructor(public steps: Step[] = []) {
    super({});
  }

  _llmType() {
    return 'scripted';
  }

  bindTools() {
    return this;
  }

  async _generate(): Promise<ChatResult> {
    return { generations: [{ message: new AIMessageChunk({ content: 'ok' }), text: 'ok' }] };
  }

  async *_streamResponseChunks(messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
    this.seen.push(messages.map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content))).join('\n'));
    let step = this.steps.shift() ?? { content: 'ok' };
    if (step instanceof Error) {
      throw step;
    }

    if (typeof step === 'function') {
      step = await step();
    }

    const message = new AIMessageChunk(step);
    yield new ChatGenerationChunk({ text: typeof message.content === 'string' ? message.content : '', message });
  }
}

interface ChatOptions {
  lead?: Step[];
  builder?: Step[];
  /** The project's one check: its exit code, or null for a project with none. */
  exitCode?: number | null;
  deps?: AgentDeps;
  workspace?: string;
}

/** A code chat that orchestrates, with a sandbox that answers every check with `exitCode`. */
function chat({
  lead = [calls(task('t1'))],
  builder = [write()],
  exitCode = 0,
  deps = {},
  workspace = mkdtempSync(join(tmpdir(), 'gate-'))
}: ChatOptions = {}) {
  writeFileSync(join(workspace, 'package.json'), JSON.stringify(exitCode === null ? {} : { scripts: { test: 'node --test' } }));
  const models = { 'p:design': new Scripted(lead), 'p:build': new Scripted(builder) };
  const commands: string[] = [];
  const service = new AgentService({
    resolveModel: (id) => models[id as keyof typeof models],
    orchestrator: () => ({ isOn: true, design: 'p:design', build: 'p:build', explore: '' }),
    diagnostics: {
      sandboxManager: {
        execute: async ({ command }) => {
          commands.push(command);

          return { output: exitCode ? 'boom in new.txt' : '', exitCode, truncated: false, sandboxed: true };
        }
      },
      getSandboxSettings: () => ({ enabled: true, network: false })
    },
    ...deps
  });
  const events: AgentEvent[] = [];
  const emit = (event: AgentEvent) => void events.push(event);
  const options: RunOptions = { threadId: 'T', workspace, model: 'p:design', mode: 'code', permission: 'auto', isOrchestrated: true };

  return {
    service,
    models,
    events,
    commands,
    options,
    emit,
    workspace,
    send: (change: Partial<RunOptions> = {}) => service.send({ ...options, ...change }, 'go', emit),
    /** What the lead was told back, by its last call to the model. */
    told: () => models['p:design'].seen.at(-1)!,
    checks: () => events.flatMap((event) => (event.type === 'sub_checks' ? [{ task: event.task, ...event.checks }] : []))
  };
}

const testRuns = (commands: string[]) => commands.filter((command) => command.includes('npm')).length;

test('passing checks are added to the report and told to the window', async () => {
  const run = chat();
  await run.send();
  assert.match(run.told(), /Checks run by the app after the builder finished\. All 1 checks passed/);
  assert.deepEqual(
    run.checks().map(({ task: id, state }) => [id, state]),
    [['t1', 'passed']]
  );
});

test('failing checks come with what failed', async () => {
  const run = chat({ exitCode: 1 });
  await run.send();
  assert.match(run.told(), /1 of 1 checks failed/);
  assert.match(run.told(), /boom in new\.txt/);
  assert.equal(run.checks()[0].state, 'failed');
});

test('a report says why no checks ran: none known, not allowed, or nothing changed', async () => {
  const cases: [string, ChatOptions, Partial<RunOptions>, RegExp][] = [
    ['no checks', { exitCode: null }, {}, /the project has no checks that are known/],
    ['nothing changed', { builder: [] }, {}, /the builder changed no files/]
  ];
  for (const [name, options, change, reason] of cases) {
    const snapshots = new SnapshotStore(mkdtempSync(join(tmpdir(), 'gate-snapshots-')));
    const run = chat({ ...options, deps: { snapshots } });
    await run.send(change);
    assert.match(run.told(), reason, name);
    assert.equal(run.checks()[0].state, 'skipped', name);
    assert.equal(testRuns(run.commands), 0, name);
  }
});

test('where the chat asks before commands, the builder edits once approved and the checks are not run', async () => {
  const run = chat();
  await run.send({ permission: 'ask' });
  await run.service.resume({ ...run.options, permission: 'ask' }, [{ type: 'approve' }], run.emit);
  assert.match(run.told(), /this chat asks before it runs commands/);
  assert.equal(testRuns(run.commands), 0);
});

test('an edit approved part way through is still seen as a change, and checked', async () => {
  const snapshots = new SnapshotStore(mkdtempSync(join(tmpdir(), 'gate-snapshots-')));
  // Edits first, then stops on a second file: the folder has already changed when the call runs again.
  const run = chat({ builder: [write(), write('w2', '/other.txt')], deps: { snapshots, allowedCommands: () => ['run_checks'] } });
  await run.send({ permission: 'ask' });
  await run.service.resume({ ...run.options, permission: 'ask' }, [{ type: 'approve' }], run.emit);
  // Nothing more is written after this, so only the first, already made, can count.
  await run.service.resume({ ...run.options, permission: 'ask' }, [{ type: 'reject' }], run.emit);
  assert.equal(run.checks().at(-1)?.state, 'passed');
  assert.equal(testRuns(run.commands), 1);
});

test('a second editing helper is refused while one works, and a read-only one is not', async () => {
  const run = chat({ lead: [calls(task('t1'), task('t2', 'general-purpose'), task('t3', 'explorer'))] });
  await run.send();
  const result = (id: string) => JSON.stringify(run.events.find((event) => event.type === 'tool_end' && event.id === id));
  assert.match(result('t2'), /only one may at a time/);
  assert.doesNotMatch(result('t1'), /only one may at a time/);
  assert.doesNotMatch(result('t3'), /only one may at a time/);
});

test('after a helper fails, the next one is allowed', async () => {
  const run = chat({ lead: [calls(task('t1')), calls(task('t2'))], builder: [new Error('model down'), write()] });
  await run.send();
  await run.send();
  assert.doesNotMatch(run.told(), /only one may at a time/);
  assert.equal(run.checks().at(-1)?.task, 't2');
});

test('a helper at work in one chat does not block another', async () => {
  let release = () => {};

  const held = new Promise<void>((resolve) => (release = resolve));
  const run = chat({
    lead: [calls(task('t1')), calls(task('t2'))],
    builder: [
      async () => {
        await held;

        return { content: 'done' };
      },
      write()
    ]
  });
  const first = run.send();
  while (!run.models['p:build'].seen.length) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  await run.send({ threadId: 'U' });
  release();
  await first;
  assert.deepEqual(
    run.checks().map((check) => check.task),
    ['t2', 't1']
  );
});

test('the outcome of the checks is kept in the transcript', async () => {
  const run = chat();
  await run.send();
  const state = run.events.reduce((current, event) => applyEvent(current, event, 0), emptyState());
  assert.equal(state.subs?.t1.checks?.state, 'passed');
});

test('after a restart there is no earlier state to compare with, so the checks run', async () => {
  const snapshots = new SnapshotStore(mkdtempSync(join(tmpdir(), 'gate-snapshots-')));
  const deps: AgentDeps = { snapshots, allowedCommands: () => ['run_checks'], checkpointer: new SqliteSaver(memoryDatabase()) };
  const first = chat({ builder: [write()], deps });
  await first.send({ permission: 'ask' });
  const second = chat({ lead: [], builder: [], deps, workspace: first.workspace });
  await second.service.resume({ ...second.options, permission: 'ask' }, [{ type: 'reject' }], second.emit);
  assert.equal(second.checks()[0]?.state, 'passed');
});

test('what the builder changed counts towards asking for a review', async () => {
  const content = 'line\n'.repeat(60);
  const run = chat({
    builder: [calls(['w1', 'write_file', { file_path: '/big.txt', content }])],
    deps: { snapshots: new SnapshotStore(mkdtempSync(join(tmpdir(), 'gate-snapshots-'))) }
  });
  await run.send();
  assert.match(run.told(), /have not asked the reviewer/);
});

test('stopping a run ends a command that is under way', async () => {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 100);
  const started = Date.now();
  const result = await new LocalUnsandboxedProvider().execute(
    { command: 'sleep 30', cwd: tmpdir(), env: { PATH: process.env.PATH ?? '' }, signal: stop.signal },
    { workspace: tmpdir(), network: false, denyReadPaths: [] }
  );
  assert.notEqual(result.exitCode, 0);
  assert.ok(Date.now() - started < 10_000);
});

/** A step that reports what it used. */
const costing = (chunk: Chunk, total: number): Chunk => ({
  ...(chunk as object),
  usage_metadata: { input_tokens: total, output_tokens: 0, total_tokens: total }
});

test('a run whose helpers pass the ceiling pauses, and carries on when told to', async () => {
  const run = chat({ builder: [costing(write(), 900), { content: 'done' }], deps: { runBudget: 500 } });
  await run.send();
  const paused = run.events.find((event) => event.type === 'ask');
  assert.match(JSON.stringify(paused), /tokens so far/);
  assert.equal(run.models['p:design'].seen.length, 1);
  await run.service.answer(run.options, [{ question: 'Keep going?', selected: ['Keep going'] }], run.emit);
  assert.equal(run.models['p:design'].seen.length, 2, 'the lead carried on');
});

test('a chat’s totals by model match its recorded calls and leave out other chats', () => {
  const usage = new UsageStore(memoryDatabase());
  const call = (threadId: string, model: string, input: number) => ({
    threadId,
    provider: 'p',
    model,
    input,
    output: 1,
    cacheRead: 2,
    cacheWrite: 0,
    reported: true
  });
  usage.record(call('T', 'small', 10));
  usage.record(call('T', 'big', 100));
  usage.record(call('T', 'small', 10));
  usage.record(call('U', 'big', 1000));
  assert.deepEqual(
    usage.byModel('T').map((row) => [row.model, row.input + row.cached + row.output, row.calls]),
    [
      ['big', 101, 1],
      ['small', 22, 2]
    ]
  );
});
