// The eval runner is itself measured here with a scripted model: a model that does the work passes, one that does nothing fails,
// and what the run cost is read from the model's usage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { runTask } from '../../evals/code/run';
import { summarize } from '../../evals/code/report';
import { appModels } from '../../evals/code/models';
import { base as baseProfile } from '../../src/main/agent/profiles';
import { TASKS } from '../../evals/code/tasks';
import type { ChatResult } from '@langchain/core/outputs';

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

test('every task starts out failing, so passing it means something', async () => {
  for (const evalTask of TASKS.filter((evalTask) => evalTask.id !== 'answer-from-code')) {
    const result = await runTask(evalTask, { model: 'x', resolveModel: () => new Scripted([[say('I give up.')]]) });
    assert.equal(result.pass, false, `${evalTask.id} passes without any work`);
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
    resolveModel: () => new Scripted([[say('At most 5 calls: the loop runs from 0 to retries inclusive, and retries defaults to 4.')]])
  });
  assert.equal(good.pass, true, good.detail);
  const wrong = await runTask(task('answer-from-code'), { model: 'm', resolveModel: () => new Scripted([[say('3 calls.')]]) });
  assert.equal(wrong.pass, false);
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
    for (const [file, body] of Object.entries({ ...evalTask.files, ...evalTask.solution })) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), body);
    }

    const verdict = await evalTask.verify(dir, 'It makes at most 5 calls: the loop runs retries + 1 times.');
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
