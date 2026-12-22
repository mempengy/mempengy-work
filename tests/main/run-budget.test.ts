import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIMessage, AIMessageChunk, HumanMessage } from '@langchain/core/messages';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { tool } from 'langchain';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { AgentService } from '../../src/main/agent/service';
import { CONTINUE, STOP, tokensThisRun } from '../../src/main/agent/run-budget';
import type { AgentEvent } from '../../src/shared/events';

const ai = (tokens: number) => new AIMessage({ content: '', usage_metadata: { input_tokens: tokens - 10, output_tokens: 10, total_tokens: tokens } });

test('only the model calls since the last user message are counted', () => {
  const a = new HumanMessage({ content: 'one', id: 'h1' });
  const b = new HumanMessage({ content: 'two', id: 'h2' });
  assert.deepEqual(tokensThisRun([a, ai(500), ai(700), b, ai(100), ai(250)]), { used: 350, runId: 'h2' });
  assert.equal(tokensThisRun([a, new AIMessage('no usage')]).used, 0);
});

/** Each model call reports 1000 tokens and asks for the same kind of tool call again, until told to stop. */
class Busy extends BaseChatModel {
  calls = 0;
  /** What each call reports using. */
  tokens = 1000;
  _llmType() {
    return 'busy';
  }

  bindTools() {
    return this as never;
  }

  async _generate(): Promise<never> {
    throw new Error('streams only');
  }

  async *_streamResponseChunks(): AsyncGenerator<ChatGenerationChunk> {
    const n = ++this.calls;
    const message =
      n >= 20
        ? new AIMessageChunk({ content: 'done', usage_metadata: { input_tokens: this.tokens - 10, output_tokens: 10, total_tokens: this.tokens } })
        : new AIMessageChunk({
            content: '',
            tool_call_chunks: [{ id: `c${n}`, name: 'step', args: JSON.stringify({ n }), index: 0 }],
            usage_metadata: { input_tokens: this.tokens - 10, output_tokens: 10, total_tokens: this.tokens }
          });
    yield new ChatGenerationChunk({ text: typeof message.content === 'string' ? message.content : '', message });
  }
}

const step = tool(async ({ n }: { n: number }) => `step ${n}`, { name: 'step', description: 'step', schema: z.object({ n: z.number() }) });

function run() {
  const model = new Busy({});
  const svc = new AgentService({ resolveModel: () => model as never, tools: () => [step], runBudget: 3000 });
  const opts = { threadId: 'T', workspace: mkdtempSync(join(tmpdir(), 'budget-')), model: 'x', permission: 'auto' as const, mode: 'code' as const };
  const events: AgentEvent[] = [];

  return { model, svc, opts, events, emit: (e: AgentEvent) => events.push(e) };
}

const asks = (events: AgentEvent[]) => events.filter((e) => e.type === 'ask') as Extract<AgentEvent, { type: 'ask' }>[];
const answer = (label: string) => [{ question: 'q', selected: [label] }] as never;

test('a run that goes past the ceiling pauses on a question; keep going carries on and asks again later', async () => {
  const h = run();
  await h.svc.send(h.opts, 'go', h.emit);
  assert.equal(asks(h.events).length, 1);
  assert.match(asks(h.events)[0].questions[0].question, /used about \d/);
  assert.deepEqual((h.events.at(-1) as { reason: string }).reason, 'interrupted');
  const callsAtPause = h.model.calls;
  assert.ok(callsAtPause <= 4, `paused near the ceiling, after ${callsAtPause} calls`);

  await h.svc.answer(h.opts, answer(CONTINUE), h.emit);
  assert.equal(asks(h.events).length, 2, 'asks again after another stretch');
  assert.ok(h.model.calls > callsAtPause);
});

test('stop ends the run without another model call, and a new message starts a fresh budget', async () => {
  const h = run();
  await h.svc.send(h.opts, 'go', h.emit);
  const calls = h.model.calls;
  await h.svc.answer(h.opts, answer(STOP), h.emit);
  assert.equal(h.model.calls, calls);
  assert.equal((h.events.at(-1) as { reason: string }).reason, 'done');
  assert.match(
    h.events
      .filter((e) => e.type === 'token')
      .map((e) => (e as { text: string }).text)
      .join(''),
    /Stopped: this task reached its token limit/
  );
});

test('a run under the ceiling never asks', async () => {
  const model = new Busy({});
  const svc = new AgentService({ resolveModel: () => model as never, tools: () => [step], runBudget: 1_000_000 });
  const events: AgentEvent[] = [];
  await svc.send({ threadId: 'T', workspace: mkdtempSync(join(tmpdir(), 'budget-')), model: 'x', permission: 'auto', mode: 'code' } as never, 'go', (e) =>
    events.push(e)
  );
  assert.equal(asks(events).length, 0);
  assert.equal((events.at(-1) as { reason: string }).reason, 'done');
});

test('without an override, a code chat has the default ceiling and a work chat has none', async () => {
  for (const mode of ['code', 'work'] as const) {
    const model = new Busy({});
    model.tokens = 3_000_000;
    const svc = new AgentService({ resolveModel: () => model as never, tools: () => [step] });
    const events: AgentEvent[] = [];
    await svc.send({ threadId: `T-${mode}`, workspace: mkdtempSync(join(tmpdir(), 'budget-')), model: 'x', permission: 'auto', mode }, 'go', (e) =>
      events.push(e)
    );
    if (mode === 'code') {
      assert.equal(asks(events).length, 1, 'code stops to ask after about 4 million tokens');
      assert.ok(model.calls <= 3);
    } else {
      assert.equal(asks(events).length, 0, 'work has no ceiling yet');
      assert.equal(model.calls, 20, 'ran to the end');
      assert.equal((events.at(-1) as { reason: string }).reason, 'done');
    }
  }
});
