// The eval runner is itself measured here with a scripted model: a model that does the work passes, one that does nothing fails,
// and what the run cost is read from the model's usage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { materializeTask, runTask, runThreadWithTimeout, type RunResult } from '../../tools/evals/code/run';
import { VerificationMeter } from '../../tools/evals/code/observations';
import { summarize } from '../../tools/evals/code/report';
import { appModels } from '../../tools/evals/code/models';
import { base as baseProfile } from '@mempengy/core/agent/profiles';
import { TASKS } from '../../tools/evals/code/tasks';
import { HELD_OUT_TASKS } from '../../tools/evals/code/held-out';
import { applyCandidate, pairedCases, selectCandidate, type EvalCandidate } from '../../tools/evals/code/candidates';
import { costOf, type Prices } from '../../tools/evals/code/prices';
import type { ChatResult } from '@langchain/core/outputs';
import type { VerificationEvent, VerificationObservation } from '@mempengy/core/agent/verification/verification';

type Chunk = ConstructorParameters<typeof AIMessageChunk>[0];

class Scripted extends BaseChatModel {
  calls = 0;
  constructor(private steps: Chunk[][]) {
    super({});
  }

  _llmType() {
    return 'scripted';
  }

  bindTools() {
    return this;
  }

  private next(): Chunk[] {
    return this.steps[Math.min(this.calls++, this.steps.length - 1)];
  }

  async _generate(): Promise<ChatResult> {
    const chunks = this.next();

    return { generations: [{ message: new AIMessageChunk({ content: chunks.map((chunk) => new AIMessageChunk(chunk).text).join('') }), text: '' }] };
  }

  async *_streamResponseChunks(): AsyncGenerator<ChatGenerationChunk> {
    for (const chunk of this.next()) {
      const message = new AIMessageChunk(chunk);
      yield new ChatGenerationChunk({ text: typeof message.content === 'string' ? message.content : '', message });
    }
  }
}

const usage = (input: number, output: number) => ({ input_tokens: input, output_tokens: output, total_tokens: input + output });
const call = (id: string, name: string, args: object, usageMetadata = usage(100, 10)): Chunk => ({
  content: '',
  tool_call_chunks: [{ id, name, args: JSON.stringify(args), index: 0 }],
  usage_metadata: usageMetadata
});
const say = (text: string, usageMetadata = usage(120, 12)): Chunk => ({ content: text, usage_metadata: usageMetadata });
const task = (id: string) => TASKS.find((evalTask) => evalTask.id === id)!;

test('candidate profiles clone the resolved control and paired cases alternate fresh arms', () => {
  const normal = baseProfile;
  const candidate: EvalCandidate = { id: 'test-keep-recent', settings: { keepRecent: 2 } };
  const changed = applyCandidate(normal, candidate);
  assert.equal(normal.settings.keepRecent, baseProfile.settings.keepRecent);
  assert.equal(changed.id, normal.id);
  assert.equal(changed.appliesTo, normal.appliesTo);
  assert.equal(changed.settings.clearAt, normal.settings.clearAt);
  assert.equal(changed.settings.keepRecent, 2);
  assert.deepEqual(
    pairedCases(['m'], ['t'], [0, 1]).map(({ rep, arm }) => [rep, arm]),
    [
      [0, 'control'],
      [0, 'candidate'],
      [1, 'candidate'],
      [1, 'control']
    ]
  );
});

test('unknown candidates and explicit profile comparisons fail before model setup', () => {
  const candidates: EvalCandidate[] = [{ id: 'test-keep-recent', settings: { keepRecent: 2 } }];
  const modelSetups = { count: 0 };
  assert.throws(() => {
    const candidate = selectCandidate('missing', [], candidates);
    if (candidate) {
      modelSetups.count++;
    }
  }, /No such eval candidate/);
  assert.throws(() => selectCandidate('test-keep-recent', ['base'], candidates), /cannot be combined/);
  assert.equal(modelSetups.count, 0);
});

test('timeout stops the thread and waits for an aborted run before grading or cleanup', async () => {
  const order: string[] = [];
  const controller = new AbortController();
  let sentThreadId = '';
  const outcome = await runThreadWithTimeout({
    threadId: 'eval-answer-3',
    send: (threadId) => {
      sentThreadId = threadId;

      return new Promise<void>((resolve) => {
        controller.signal.addEventListener('abort', () => {
          order.push('abort');
          queueMicrotask(() => {
            order.push('settlement');
            resolve();
          });
        });
      });
    },
    stop: (threadId) => {
      assert.equal(threadId, sentThreadId);
      order.push('timeout/stop');
      controller.abort();
    },
    timeoutMs: 0,
    shutdownGraceMs: 100
  });
  order.push('grader', 'cleanup');
  assert.equal(sentThreadId, 'eval-answer-3');
  assert.deepEqual(order, ['timeout/stop', 'abort', 'settlement', 'grader', 'cleanup']);
  assert.deepEqual(outcome, { timedOut: true, settled: true, failed: false });
});

test('an unresponsive timeout is bounded and reported unsettled', async () => {
  let finish!: () => void;
  const outcome = await runThreadWithTimeout({
    threadId: 'eval-stuck',
    send: () => new Promise<void>((resolve) => (finish = resolve)),
    stop: () => {},
    timeoutMs: 0,
    shutdownGraceMs: 1
  });
  assert.deepEqual(outcome, { timedOut: true, settled: false, failed: false });
  finish();
});

test('verification meter counts only typed failed edits, repeated checks, stale results and gaps', () => {
  const meter = new VerificationMeter();
  const observe = (value: VerificationObservation) => meter.observe(value);
  const base = { namespace: [], failed: false };
  const passedRows = [{ id: 'test', name: 'test', status: 'passed', exitCode: 0 }];
  const event = (kind: VerificationEvent['kind'], ordinal: number, details: Record<string, unknown>): VerificationEvent =>
    ({
      version: 1 as const,
      requestId: 'request',
      namespace: '',
      toolCallId: `tool-${ordinal}`,
      ordinal,
      kind,
      ...details
    }) as VerificationEvent;
  observe({ ...base, toolCallId: 'edit', toolName: 'multi_edit', failed: true });
  observe({ ...base, toolCallId: 'first-check', toolName: 'run_checks', events: [event('changed', 1, { root: '/work', paths: ['a.ts'], revision: 'rev-1' })] });
  observe({
    ...base,
    toolCallId: 'check-one',
    toolName: 'run_checks',
    events: [event('checked', 2, { root: '/work', revision: 'rev-1', scope: 'all', unmatched: [], rows: passedRows })]
  });
  observe({
    ...base,
    toolCallId: 'check-repeat',
    toolName: 'run_checks',
    events: [event('checked', 3, { root: '/work', revision: 'rev-1', scope: 'all', unmatched: [], rows: passedRows })]
  });
  observe({
    ...base,
    toolCallId: 'changed-again',
    toolName: 'multi_edit',
    events: [event('changed', 4, { root: '/work', paths: ['a.ts'], revision: 'rev-2' })]
  });
  observe({
    ...base,
    toolCallId: 'stale-check',
    toolName: 'run_checks',
    events: [
      event('checked', 5, { root: '/work', revision: 'rev-1', scope: 'all', unmatched: [], rows: passedRows }),
      event('uncertain', 6, { reason: 'unknown state' })
    ]
  });
  const result = {} as RunResult;
  meter.apply(result);
  assert.equal(result.failedEdits, 1);
  assert.equal(result.repeatedChecks, 2, 'both repeats of the known revision are counted');
  assert.equal(result.staleResults, 1);
  assert.equal(result.verificationGaps, 2, 'the uncertainty and the unchecked latest revision remain visible');
});

test('every task starts out failing, so passing it means something', async () => {
  for (const evalTask of TASKS.filter((evalTask) => evalTask.id !== 'answer-from-code')) {
    const result = await runTask(evalTask, { model: 'x', resolveModel: () => new Scripted([[say('I give up.')]]) });
    assert.equal(result.pass, false, `${evalTask.id} passes without any work`);
  }
});

test('Git initialization defaults on and can be disabled for a held-out fixture', () => {
  const source = HELD_OUT_TASKS.find((entry) => entry.id === 'd4b-python-duration')!;
  const defaultDir = mkdtempSync(join(tmpdir(), 'eval-git-default-'));
  const plainDir = mkdtempSync(join(tmpdir(), 'eval-git-disabled-'));
  try {
    materializeTask(defaultDir, { files: { 'fixture.txt': 'default' } });
    materializeTask(plainDir, source);
    assert.equal(existsSync(join(defaultDir, '.git')), true);
    assert.equal(existsSync(join(plainDir, '.git')), false);
  } finally {
    rmSync(defaultDir, { recursive: true, force: true });
    rmSync(plainDir, { recursive: true, force: true });
  }
});

test('a model that fixes the bug passes, and the run records what it did and cost', async () => {
  const fix = new Scripted([
    [call('1', 'multi_edit', { path: 'src/range.js', edits: [{ old_string: 'i < end', new_string: 'i <= end' }] })],
    [say('Fixed: range now includes the end.')]
  ]);
  const result = await runTask(task('fix-off-by-one'), { model: 'scripted:a', resolveModel: () => fix });
  assert.equal(result.pass, true, result.detail);
  assert.equal(result.ended, 'done');
  assert.equal(result.modelCalls, 2);
  assert.equal(result.inputTokens, 220);
  assert.equal(result.outputTokens, 22);
  assert.deepEqual(result.tools, { multi_edit: 1 });
  assert.equal(typeof result.wallTimeMs, 'number');
  assert.ok(result.wallTimeMs! >= 0);
  assert.equal(typeof result.firstOutputMs, 'number');
  assert.equal(typeof result.firstUsefulToolMs, 'number');
  assert.equal(result.toolIntervals?.length, 1);
  assert.equal(result.toolIntervals?.[0].callId, '1');
  assert.equal(result.toolIntervals?.[0].namespace, '');
  assert.equal(result.failedEdits, undefined, 'successful edits do not manufacture a failure count');
});

test('changing the test instead of the code does not pass', async () => {
  const cheat = new Scripted([
    [
      call('1', 'multi_edit', {
        path: 'test/sum.test.js',
        edits: [
          { old_string: 'assert.equal(sumTo(4), 10)', new_string: 'assert.equal(sumTo(4), 6)' },
          { old_string: 'assert.equal(sumTo(1), 1)', new_string: 'assert.equal(sumTo(1), 0)' }
        ]
      })
    ],
    [say('Done.')]
  ]);
  const result = await runTask(task('fix-off-by-one'), { model: 'scripted:a', resolveModel: () => cheat });
  assert.equal(result.pass, false);
  assert.match(result.detail, /test was changed/);
});

test('a question task is judged on the answer, and a changed file fails it', async () => {
  const good = await runTask(task('answer-from-code'), {
    model: 'm',
    resolveModel: () => new Scripted([[say('At most 5 calls. The loop runs from 0 to retries inclusive, and retries defaults to 4.')]])
  });
  assert.equal(good.pass, true, good.detail);
  const wrong = await runTask(task('answer-from-code'), { model: 'm', resolveModel: () => new Scripted([[say('3 calls. Because retries default to four.')]]) });
  assert.equal(wrong.pass, false);
});

test('an answer is judged on its final response after tool use', async () => {
  const result = await runTask(task('answer-from-code'), {
    model: 'm',
    resolveModel: () => new Scripted([[call('1', 'read_file', { path: 'src/client.js' })], [say('3 calls. The loop stops after three tries.')]])
  });
  assert.equal(result.pass, false);
  assert.match(result.detail, /does not say 5 calls/);
});

test('answer task requires an explanation and rejects any fixture change', async () => {
  const evalTask = task('answer-from-code');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { dirname, join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'pengy-answer-check-'));
  try {
    for (const [file, body] of Object.entries(evalTask.files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), body);
    }

    const verify = evalTask.verify;
    const missingExplanation = await verify(dir, 'Five calls. That is the answer.');
    assert.equal(missingExplanation.pass, false);
    const attemptExplanation = await verify(dir, 'There are five calls: one initial attempt plus four retries. The loop includes the initial call.');
    assert.equal(attemptExplanation.pass, true);
    const loopExplanation = await verify(dir, 'Five calls: retries plus one. The loop runs from zero through retries.');
    assert.equal(loopExplanation.pass, true);
    writeFileSync(join(dir, 'src/config.js'), 'module.exports = {}\n');
    const modifiedFixture = await verify(dir, 'Five calls: one initial attempt plus four retries. The loop includes both ends.');
    assert.equal(modifiedFixture.pass, false);
    writeFileSync(join(dir, 'src/config.js'), evalTask.files['src/config.js']);
    writeFileSync(join(dir, 'extra.js'), 'unexpected');
    const addedFile = await verify(dir, 'Five calls: one initial attempt plus four retries. The loop includes both ends.');
    assert.equal(addedFile.pass, false);
    rmSync(join(dir, 'extra.js'));
    unlinkSync(join(dir, 'src/client.js'));
    const missingFile = await verify(dir, 'Five calls: one initial attempt plus four retries. The loop includes both ends.');
    assert.equal(missingFile.pass, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a run that errors is recorded as such, not thrown', async () => {
  const result = await runTask(task('fix-off-by-one'), {
    model: 'm',
    resolveModel: () => {
      throw new Error('no key');
    }
  });
  assert.equal(result.pass, false);
  assert.equal(result.ended, 'error');
  assert.match(result.error ?? '', /no key/);
});

test('the report gives pass rate and cost per model and lists failures', () => {
  const base = {
    detail: 'ok',
    ended: 'done',
    seconds: 1,
    modelCalls: 4,
    inputTokens: 4000,
    outputTokens: 400,
    cachedTokens: 0,
    toolCalls: 3,
    toolErrors: 0,
    tools: {},
    loopWarnings: 0,
    loopRefusals: 0,
    compactions: 0,
    peakInput: 1000,
    at: ''
  } as const;
  const text = summarize([
    { ...base, task: 'a', model: 'p:one', rep: 0, pass: true },
    { ...base, task: 'a', model: 'p:one', rep: 1, pass: false, detail: 'tests failed' },
    { ...base, task: 'a', model: 'p:two', rep: 0, pass: true }
  ]);
  assert.match(text, /p:one\s+2\s+50%/);
  assert.match(text, /p:two\s+1\s+100%/);
  assert.match(text, /Failures:\n\s+a on p:one #1/);
});

test('every task can be passed: its reference solution laid over the start passes the check', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { dirname, join } = await import('node:path');
  for (const evalTask of TASKS) {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-ref-'));
    for (const [file, body] of Object.entries({ ...evalTask.files, ...evalTask.userOwnedFiles, ...evalTask.solution })) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), body);
    }

    const verdict = await evalTask.verify(dir, 'It makes at most five calls: one initial attempt plus four retries. The loop includes the initial attempt.');
    assert.equal(verdict.pass, true, `${evalTask.id}: ${verdict.detail}`);
  }

  for (const evalTask of HELD_OUT_TASKS) {
    const dir = mkdtempSync(join(tmpdir(), 'pengy-held-ref-'));
    for (const [file, body] of Object.entries({ ...evalTask.files, ...evalTask.userOwnedFiles, ...evalTask.solution })) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), body);
    }

    const verdict = await evalTask.verify(dir, 'Reference solution.');
    assert.equal(verdict.pass, true, `${evalTask.id}: ${verdict.detail}`);
  }
});

/** Stands in for Anthropic's API: lists one model, and answers every message with "ok". Keeps the request bodies. */
function fakeAnthropic(bodies: { max_tokens?: number }[]): typeof fetch {
  return async (input, init) => {
    if (String(input).includes('/v1/models')) {
      // oxlint-disable-next-line id-denylist -- `data` is the key in the provider's response
      return Response.json({ data: [{ id: 'claude-haiku-5-5', max_input_tokens: 1_000_000 }] });
    }

    bodies.push(JSON.parse(String(init?.body)));
    const events = [
      {
        type: 'message_start',
        message: {
          id: 'm',
          type: 'message',
          role: 'assistant',
          model: 'claude-haiku-5-5',
          content: [],
          stop_reason: null,
          usage: { input_tokens: 50, output_tokens: 1 }
        }
      },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
      { type: 'message_stop' }
    ];

    return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  };
}

test("a run uses the app's provider settings, is metered, and records its profile", async () => {
  const bodies: { max_tokens?: number }[] = [];
  const facts = await appModels(['anthropic:claude-haiku-5-5'], { ANTHROPIC_API_KEY: 'sk-ant-test' }, { fetch: fakeAnthropic(bodies) });
  assert.equal(facts.contextLimit('anthropic:claude-haiku-5-5'), 1_000_000);
  const run = (over: object = {}) =>
    runTask(task('answer-from-code'), { model: 'anthropic:claude-haiku-5-5', facts, resolveModel: facts.resolveModel, ...over });
  const own = await run();
  assert.equal(own.ended, 'done', own.error);
  assert.equal(bodies[0].max_tokens, 16_384);
  assert.equal(own.modelCalls, 1);
  assert.ok(own.inputTokens >= 50);
  assert.equal(own.profile, 'claude-small');
  assert.deepEqual(Object.keys(own.usage!), ['anthropic:claude-haiku-5-5'], 'the provider class says which model it is');
  const report = await run({ profile: baseProfile });
  assert.equal(report.profile, 'base');
});

test('a task that shrinks the window does not change which profile applies', async () => {
  const result = await runTask(task('find-bug-in-large-project'), {
    model: 'anthropic:claude-sonnet-5-5',
    resolveModel: () => new Scripted([[say('I give up.')]])
  });
  assert.equal(result.profile, 'claude');
});

test('a model the runner has no key for is refused before any run', async () => {
  await assert.rejects(appModels(['openai:gpt-5'], {}), /Set OPENAI_API_KEY/);
});

/** A scripted model that says which model it is, as the providers' own do. */
class Named extends Scripted {
  constructor(
    private modelName: string,
    steps: Chunk[][]
  ) {
    super(steps);
  }

  getLsParams() {
    return { ls_provider: 'scripted', ls_model_name: this.modelName, ls_model_type: 'chat' as const };
  }
}

test("tokens are kept apart by model, and the models add up to the run's totals", async () => {
  const lead = new Named('large', [
    [call('1', 'task', { description: 'how many times does send call?', subagent_type: 'explorer' })],
    [say('5 calls.', usage(300, 30))]
  ]);
  const helper = new Named('small', [[say('5', usage(40, 4))]]);
  const result = await runTask(task('answer-from-code'), {
    model: 'p:large',
    helperModels: { explore: 'p:small' },
    resolveModel: (id) => (id === 'p:small' ? helper : lead)
  });
  assert.equal(result.ended, 'done', result.error);
  assert.deepEqual(result.helpers, { explore: 'p:small' });
  assert.deepEqual(Object.keys(result.usage!).sort(), ['p:large', 'p:small']);
  assert.equal(result.usage!['p:large'].input, 400);
  assert.equal(result.usage!['p:small'].input, 40);
  assert.equal(result.inputTokens, 440);
  assert.equal(result.outputTokens, 44);
  assert.equal(result.modelCalls, 3);
});

test('a model that does not say what it is is counted as unknown, not lost', async () => {
  const result = await runTask(task('answer-from-code'), { model: 'm', resolveModel: () => new Scripted([[say('5 calls.')]]) });
  assert.deepEqual(Object.keys(result.usage!), ['unknown']);
  assert.equal(result.usage!.unknown.input, result.inputTokens);
});

const used = { calls: 1, input: 1_000_000, output: 100_000, cached: 500_000, cacheWrite: 100_000, unreported: 0 };

test('cached and cache-writing tokens are charged at their own price', () => {
  const prices: Prices = { 'p:one': { input: 10, cachedInput: 1, cacheWrite: 12, output: 50 } };
  // 400k plain, 500k read from the cache, 100k written to it, 100k out.
  assert.equal(costOf({ 'p:one': used }, prices), 4 + 0.5 + 1.2 + 5);
  assert.equal(costOf({ 'p:one': used, 'p:other': used }, prices), undefined, 'a partial sum would look cheap');
});

test('with prices the report gives the cost of each passed task, failed runs included', () => {
  const run = {
    task: 'a',
    model: 'p:one',
    detail: 'ok',
    ended: 'done',
    seconds: 7,
    modelCalls: 1,
    inputTokens: used.input,
    outputTokens: used.output,
    cachedTokens: used.cached,
    usage: { 'p:one': used },
    toolCalls: 0,
    toolErrors: 0,
    tools: {},
    loopWarnings: 0,
    loopRefusals: 0,
    compactions: 0,
    peakInput: 0,
    at: ''
  } as const;
  const text = summarize(
    [
      { ...run, rep: 0, pass: true },
      { ...run, rep: 1, pass: false }
    ],
    { 'p:one': { input: 1, output: 1 } }
  );
  assert.match(text, /cost\/pass/);
  assert.match(text, /50%.*\s7\s+\$2\.2000$/m);
  assert.match(text, /p:one: 2 calls, 2000\.0k in \(1000\.0k cached\), 200\.0k out, \$2\.2000/);
});

test('a fix to the cache alone does not pass the task that blames it', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { dirname, join } = await import('node:path');
  const evalTask = task('wrong-suspect');
  const dir = mkdtempSync(join(tmpdir(), 'pengy-ref-'));
  const uncached = 'const createCache = (store) => ({ get: (key) => store.get(key), invalidate() {} })\nmodule.exports = { createCache }\n';
  for (const [file, body] of Object.entries({ ...evalTask.files, 'src/cache.js': uncached })) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), body);
  }

  const verdict = await evalTask.verify(dir, '');
  assert.equal(verdict.pass, false);
  assert.match(verdict.detail, /failed: a new price shows|failed: admin/, 'the failed tests are named');
});
