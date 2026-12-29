// The gateway counts tokens from the provider's answer. For the same bytes it records what today's code records: the models' own
// libraries read each answer, and the meter is given the answer in every way it can arrive.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { AnthropicProvider } from '@mempengy/core/agent/providers/anthropic';
import { GoogleProvider } from '@mempengy/core/agent/providers/google';
import { OllamaProvider } from '@mempengy/core/agent/providers/ollama';
import { OpenAIChatGptProvider } from '@mempengy/core/agent/providers/openai-chatgpt';
import { OpenRouterProvider } from '@mempengy/core/agent/providers/openrouter';
import type { ModelProvider } from '@mempengy/core/agent/providers/types';
import { createUsageMeter, type TokenCounts } from '@mempengy/core/container/control/usage-meter';
import { createUsageRecorder, type UsageCall } from '@mempengy/core/usage';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const events = (...all: object[]) => all.map((each) => `event: ${(each as { type?: string }).type ?? 'message'}\ndata: ${JSON.stringify(each)}\n\n`).join('');
const lines = (...all: object[]) => all.map((each) => `${JSON.stringify(each)}\n`).join('');

/** An answer of a provider, as its library is given it. */
interface Answered {
  provider: ModelProvider;
  model: string;
  body: string;
  contentType: string;
  isStreamed: boolean;
}

/** What today's code records when the model's library reads this answer. */
async function recordedByLibrary({ provider, model, body, contentType, isStreamed }: Answered) {
  globalThis.fetch = async () => new Response(body, { headers: { 'content-type': contentType } });
  const calls: UsageCall[] = [];
  const chat = (await provider.createChatModel(model, '', {
    apiKey: 'key',
    baseUrl: 'http://vendor.invalid',
    callbacks: [createUsageRecorder({ record: async (call) => void calls.push(call) }, provider.meta.id, model)]
  })) as BaseLanguageModel & { stream: (input: string) => Promise<AsyncIterable<unknown>>; invoke: (input: string) => Promise<unknown> };
  if (isStreamed) {
    for await (const _ of await chat.stream('hello')) {
      // Read to the end.
    }
  } else {
    await chat.invoke('hello');
  }

  const [{ input, output, cacheRead, cacheWrite, reported }] = calls;

  return { input, output, cacheRead, cacheWrite, reported };
}

/** What the gateway counts, with the answer cut into pieces of `size` bytes. */
function counted(body: string, contentType: string, size: number): TokenCounts {
  const meter = createUsageMeter(contentType);
  const bytes = Buffer.from(body);
  for (let at = 0; at < bytes.length; at += size) {
    meter.take(bytes.subarray(at, at + size));
  }

  const { model: _model, ...counts } = meter.finish();

  return counts;
}

/** A user's words that look like counts, which must not be taken for them. */
const TRAP = 'é€😀 "usage":{"input_tokens":999999,"output_tokens":999999,"prompt_tokens":999999} "eval_count":999999';

const SSE = 'text/event-stream';
const JSON_TYPE = 'application/json';

const anthropicStream = (delta: object) =>
  events(
    {
      type: 'message_start',
      message: {
        id: 'm',
        type: 'message',
        role: 'assistant',
        model: 'claude-x',
        content: [],
        usage: { input_tokens: 12, cache_read_input_tokens: 3000, cache_creation_input_tokens: 70, output_tokens: 1 }
      }
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: TRAP } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: delta },
    { type: 'message_stop' }
  );

const completion = (usage: object) => ({
  id: 'c',
  object: 'chat.completion',
  model: 'gpt-x',
  choices: [{ index: 0, message: { role: 'assistant', content: TRAP }, finish_reason: 'stop' }],
  usage
});
const completionStream = (usage: object) =>
  `${[
    { id: 'c', object: 'chat.completion.chunk', model: 'gpt-x', choices: [{ index: 0, delta: { role: 'assistant', content: TRAP } }], usage: null },
    { id: 'c', object: 'chat.completion.chunk', model: 'gpt-x', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: null },
    { id: 'c', object: 'chat.completion.chunk', model: 'gpt-x', choices: [], usage }
  ]
    .map((each) => `data: ${JSON.stringify(each)}\n\n`)
    .join('')}data: [DONE]\n\n`;

const OPENAI_USAGE = {
  prompt_tokens: 400,
  completion_tokens: 30,
  total_tokens: 430,
  prompt_tokens_details: { cached_tokens: 256, cache_write_tokens: 16 },
  completion_tokens_details: { reasoning_tokens: 9 }
};

const output = [{ type: 'message', id: 'msg', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: TRAP, annotations: [] }] }];
const responseUsage = {
  input_tokens: 90,
  input_tokens_details: { cached_tokens: 40 },
  output_tokens: 11,
  output_tokens_details: { reasoning_tokens: 4 },
  total_tokens: 101
};
const response = { id: 'resp', object: 'response', model: 'gpt-5', status: 'completed', output, usage: responseUsage };
const responseStream = events(
  { type: 'response.created', sequence_number: 0, response: { ...response, status: 'in_progress', output: [], usage: null } },
  { type: 'response.output_text.delta', sequence_number: 1, output_index: 0, content_index: 0, item_id: 'msg', delta: TRAP },
  { type: 'response.completed', sequence_number: 2, response }
);

const googleAnswer = {
  candidates: [{ content: { role: 'model', parts: [{ text: TRAP }] }, finishReason: 'STOP', index: 0 }],
  usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 8, thoughtsTokenCount: 5, cachedContentTokenCount: 20, totalTokenCount: 63 },
  modelVersion: 'gemini-x'
};

const ollamaAnswer = {
  model: 'llama',
  created_at: '2026-01-01T00:00:00Z',
  message: { role: 'assistant', content: TRAP },
  done: true,
  done_reason: 'stop',
  prompt_eval_count: 21,
  eval_count: 34
};
const ollamaStream = lines({ ...ollamaAnswer, done: false, prompt_eval_count: undefined, eval_count: undefined }, ollamaAnswer);

interface Case {
  name: string;
  provider: ModelProvider;
  model: string;
  body: string;
  contentType: string;
  isStreamed: boolean;
}

const CASES: Case[] = [
  {
    name: 'Anthropic, streamed',
    provider: new AnthropicProvider(),
    model: 'claude-x',
    body: anthropicStream({ output_tokens: 44 }),
    contentType: SSE,
    isStreamed: true
  },
  {
    name: 'Anthropic, streamed, with the last message repeating the input',
    provider: new AnthropicProvider(),
    model: 'claude-x',
    body: anthropicStream({ input_tokens: 12, output_tokens: 44, cache_read_input_tokens: null, cache_creation_input_tokens: null }),
    contentType: SSE,
    isStreamed: true
  },
  {
    name: 'Anthropic, whole',
    provider: new AnthropicProvider(),
    model: 'claude-x',
    body: JSON.stringify({
      id: 'm',
      type: 'message',
      role: 'assistant',
      model: 'claude-x',
      content: [{ type: 'text', text: TRAP }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 5, output_tokens: 6, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 }
    }),
    contentType: JSON_TYPE,
    isStreamed: false
  },
  {
    name: 'OpenAI chat completions, streamed',
    provider: new OpenRouterProvider(),
    model: 'vendor/m',
    body: completionStream(OPENAI_USAGE),
    contentType: SSE,
    isStreamed: true
  },
  {
    name: 'OpenRouter, whole',
    provider: new OpenRouterProvider(),
    model: 'vendor/m',
    body: JSON.stringify(completion(OPENAI_USAGE)),
    contentType: JSON_TYPE,
    isStreamed: false
  },
  {
    name: 'a completion that reports nothing',
    provider: new OpenRouterProvider(),
    model: 'vendor/m',
    body: JSON.stringify(completion({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 })),
    contentType: JSON_TYPE,
    isStreamed: false
  },
  { name: 'OpenAI responses, streamed', provider: new OpenAIChatGptProvider(), model: 'gpt-5', body: responseStream, contentType: SSE, isStreamed: true },
  {
    name: 'Google, whole',
    provider: new GoogleProvider(),
    model: 'gemini-x',
    body: JSON.stringify(googleAnswer),
    contentType: JSON_TYPE,
    isStreamed: false
  },
  {
    name: 'Google, streamed in one message',
    provider: new GoogleProvider(),
    model: 'gemini-x',
    body: `data: ${JSON.stringify(googleAnswer)}\r\n\r\n`,
    contentType: SSE,
    isStreamed: true
  },
  { name: 'Ollama, streamed', provider: new OllamaProvider(), model: 'llama', body: ollamaStream, contentType: 'application/x-ndjson', isStreamed: true }
];

for (const { name, provider, model, body, contentType, isStreamed } of CASES) {
  test(`${name}: the gateway counts what today's code records, however the answer is cut`, async () => {
    const expected = await recordedByLibrary({ provider, model, body, contentType, isStreamed });
    assert.equal(expected.reported, expected.input + expected.output > 0);
    for (const size of [1, 2, 3, 7, 64, body.length * 4]) {
      assert.deepEqual(counted(body, contentType, size), expected, `pieces of ${size}`);
    }
  });
}

// The one answer where the numbers differ: Google repeats the running totals in every piece, and its library adds the cached tokens
// of all of them together. The answer says 20.
test('Google’s cached tokens in a streamed answer are counted once', async () => {
  const piece = (output: number) =>
    `data: ${JSON.stringify({
      candidates: [{ content: { role: 'model', parts: [{ text: TRAP }] }, index: 0 }],
      usageMetadata: { promptTokenCount: 50, candidatesTokenCount: output, cachedContentTokenCount: 20, totalTokenCount: 50 + output }
    })}\r\n\r\n`;
  const body = piece(3) + piece(5) + piece(8);
  const today = await recordedByLibrary({ provider: new GoogleProvider(), model: 'gemini-x', body, contentType: SSE, isStreamed: true });
  assert.deepEqual(counted(body, SSE, 3), { ...today, cacheRead: 20 });
  assert.equal(today.cacheRead, 60);
});

test('an answer cut off half-way counts what had arrived', () => {
  const body = anthropicStream({ output_tokens: 44 });
  const half = body.slice(0, body.indexOf('message_delta'));
  assert.deepEqual(counted(half, SSE, 5), { input: 3082, output: 1, cacheRead: 3000, cacheWrite: 70, reported: true });
  assert.deepEqual(counted(body.slice(0, 40), SSE, 5), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reported: false });
  const whole = JSON.stringify(completion(OPENAI_USAGE));
  assert.equal(counted(whole.slice(0, whole.indexOf('"completion_tokens_details"')), JSON_TYPE, 9).reported, false);
});

test('a very long answer before the counts does not hide them', () => {
  const body = JSON.stringify(completion(OPENAI_USAGE)).replace('é€', 'x'.repeat(12 * 1024 * 1024));
  assert.equal(counted(body, JSON_TYPE, 64 * 1024).input, 400);
});

test('the model is the one the answer names', () => {
  const meter = createUsageMeter(SSE);
  meter.take(Buffer.from(anthropicStream({ output_tokens: 2 })));
  assert.equal(meter.finish().model, 'claude-x');
});
