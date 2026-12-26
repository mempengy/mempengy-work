import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIMessageChunk, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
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
import { verificationFor, type VerificationEvent } from '../../src/main/agent/verification';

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

async function historyOf(run: ReturnType<typeof chat>, threadId = 'T'): Promise<BaseMessage[]> {
  const built = [
    ...(
      run.service as unknown as { agents: Map<string, { agent: { getState(config: unknown): Promise<{ values: { messages: BaseMessage[] } }> } }> }
    ).agents.values()
  ][0];
  assert.ok(built, 'the lead agent was built');

  return (await built.agent.getState({ configurable: { thread_id: threadId } })).values.messages;
}

function taskResultOf(messages: BaseMessage[]): ToolMessage {
  const result = messages.find((message) => ToolMessage.isInstance(message) && message.name === 'task');
  assert.ok(result && ToolMessage.isInstance(result), 'the delegated task result is in the lead history');

  return result;
}

function verificationEventsOf(message: ToolMessage): VerificationEvent[] {
  const events = message.additional_kwargs.verificationEvents;

  return Array.isArray(events) ? (events as VerificationEvent[]) : [];
}

test('passing checks are added to the report and told to the window', async () => {
  const run = chat();
  await run.send();
  assert.match(run.told(), /Checks run by the app after the builder finished\. All 1 checks passed/);
  assert.deepEqual(
    run.checks().map(({ task: id, state }) => [id, state]),
    [['t1', 'passed']]
  );
});

test('builder result carries one ordered root change and check batch for the lead', async () => {
  const snapshots = new SnapshotStore(mkdtempSync(join(tmpdir(), 'gate-verification-')));
  const run = chat({ deps: { snapshots } });
  await run.send();

  const messages = await historyOf(run);
  const result = taskResultOf(messages);
  const events = verificationEventsOf(result);
  assert.deepEqual(
    events.map((event) => event.kind),
    ['changed', 'checked']
  );
  assert.deepEqual(
    events.map((event) => event.ordinal),
    [0, 1]
  );
  assert.ok(events[0].kind === 'changed' && events[0].paths.includes('new.txt'));
  assert.ok(events[1].kind === 'checked' && events[1].rows.length === 1 && events[1].rows[0].status === 'passed');
  assert.equal(events[0].requestId, events[1].requestId);
  assert.equal(events[0].toolCallId, 't1');
  assert.equal(result.additional_kwargs.wasChecked, true);
  assert.equal((result.additional_kwargs.checkReports as unknown[]).length, 1);
  assert.equal(
    [...verificationFor(messages).roots.get(run.workspace)!.checks.values()].some((row) => row.status === 'passed'),
    true
  );
});

test('failing checks come with what failed', async () => {
  const run = chat({ exitCode: 1 });
  await run.send();
  assert.match(run.told(), /1 of 1 checks failed/);
  assert.match(run.told(), /boom in new\.txt/);
  assert.equal(run.checks()[0].state, 'failed');
});

test('a changed folder with no checks is reported as skipped, not passed', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'gate-mixed-'));
  const extra = mkdtempSync(join(tmpdir(), 'gate-extra-'));
  const snapshots = new SnapshotStore(mkdtempSync(join(tmpdir(), 'gate-snapshots-')));
  const run = chat({
    workspace,
    builder: [
      calls(
        ['main-write', 'write_file', { file_path: '/main.txt', content: 'main' }],
        ['extra-write', 'write_file', { file_path: `${extra}/extra.txt`, content: 'extra' }]
      )
    ],
    deps: { snapshots }
  });
  await run.send({ folders: [extra] });
  assert.equal(run.checks()[0]?.state, 'skipped');
  assert.match(run.checks()[0]?.summary ?? '', new RegExp(`${extra.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: checks skipped`));
});

test('delegated reports retain duplicate check names and identify the folder without checks', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'gate-duplicate-checks-'));
  const extra = mkdtempSync(join(tmpdir(), 'gate-no-checks-'));
  const snapshots = new SnapshotStore(mkdtempSync(join(tmpdir(), 'gate-snapshots-')));
  mkdirSync(join(workspace, '.pengy'), { recursive: true });
  writeFileSync(
    join(workspace, '.pengy', 'checks.json'),
    JSON.stringify({
      checks: [
        { name: 'test', command: 'one' },
        { name: 'test', command: 'two' }
      ]
    })
  );
  const run = chat({
    workspace,
    builder: [
      calls(
        ['main-write', 'write_file', { file_path: '/main.txt', content: 'main' }],
        ['extra-write', 'write_file', { file_path: `${extra}/extra.txt`, content: 'extra' }]
      )
    ],
    deps: { snapshots }
  });
  await run.send({ folders: [extra] });

  const result = taskResultOf(await historyOf(run));
  const reports = result.additional_kwargs.checkReports as Array<{ root: string; rows: Array<{ id: string; name: string; status: string }> }>;
  const main = reports.find((report) => report.root === workspace)!;
  const skipped = reports.find((report) => report.root === extra)!;
  assert.equal(main.rows.length, 2);
  assert.deepEqual(
    main.rows.map((row) => row.name),
    ['test', 'test']
  );
  assert.notEqual(main.rows[0].id, main.rows[1].id);
  assert.equal(skipped.rows.length, 0);
  assert.match(run.told(), new RegExp(`${extra.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: checks skipped`));
  const events = verificationEventsOf(result);
  assert.ok(events.some((event) => event.kind === 'checked' && event.root === workspace && event.rows.length === 2));
  assert.ok(events.some((event) => event.kind === 'uncertain' && event.root === extra));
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
  const result = taskResultOf(await historyOf(run));
  const events = verificationEventsOf(result);
  assert.deepEqual(
    events.map((event) => event.kind),
    ['changed', 'checked']
  );
  assert.deepEqual(
    events.map((event) => event.ordinal),
    [0, 1],
    'approval replay uses one stable ordered batch'
  );
});

test('unavailable builder snapshots keep delegated changes uncertain', async () => {
  const run = chat({ builder: [write()], deps: {} });
  await run.send();
  const result = taskResultOf(await historyOf(run));
  assert.ok(verificationEventsOf(result).some((event) => event.kind === 'uncertain' && event.root === run.workspace));
  assert.equal(
    verificationEventsOf(result).some((event) => event.kind === 'checked'),
    false
  );
});

test('a failed editing helper with unavailable state is uncertain, while read-only helpers have no edit evidence', async () => {
  const failed = chat({ builder: [new Error('model down')], deps: {} });
  await failed.send();
  const failure = taskResultOf(await historyOf(failed));
  assert.equal(failure.status, 'error');
  assert.equal(failure.additional_kwargs.wasChecked, false);
  assert.ok(verificationEventsOf(failure).some((event) => event.kind === 'uncertain'));

  const reader = chat({ lead: [calls(task('reader', 'explorer'))], builder: [], deps: {} });
  await reader.send();
  const readOnlyResult = taskResultOf(await historyOf(reader));
  assert.deepEqual(verificationEventsOf(readOnlyResult), []);
});

test('a later lead edit invalidates the builder check evidence', async () => {
  const snapshots = new SnapshotStore(mkdtempSync(join(tmpdir(), 'gate-lead-edit-')));
  const run = chat({
    lead: [calls(task('t1')), calls(['lead-edit', 'write_file', { file_path: '/new.txt', content: 'changed by lead' }]), { content: 'Done.' }],
    deps: { snapshots }
  });
  await run.send();
  const messages = await historyOf(run);
  const state = verificationFor(messages);
  const root = state.roots.get(run.workspace)!;
  assert.equal(root.checks.size, 0);
  assert.equal(root.checkRevision, undefined);
  assert.ok(state.roots.get(run.workspace)?.paths.includes('new.txt'));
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
  assert.match(run.told(), /Relevant checks pass.*reviewer/);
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

test('a chat’s totals by model match its recorded calls and leave out other chats', async () => {
  const { wrapSqliteDatabase } = await import('../../src/main/persistence');
  const usage = new UsageStore(wrapSqliteDatabase(memoryDatabase()));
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
  await usage.record(call('T', 'small', 10));
  await usage.record(call('T', 'big', 100));
  await usage.record(call('T', 'small', 10));
  await usage.record(call('U', 'big', 1000));
  assert.deepEqual(
    (await usage.byModel('T')).map((row) => [row.model, row.input + row.cached + row.output, row.calls]),
    [
      ['big', 101, 1],
      ['small', 22, 2]
    ]
  );
});
