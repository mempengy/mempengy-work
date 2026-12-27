import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { MAX_ROUNDS, runScope, scopeSummary, type ScopeRun } from '../../../tools/evals/huddle/scope';
import { SCOPE_TASKS } from '../../../tools/evals/huddle/scope-tasks';

interface ToolStep {
  name: string;
  args: object;
}

const ask = (question: string): ToolStep => ({ name: 'ask_user', args: { questions: [{ question, header: 'Scope' }] } });
const propose: ToolStep = { name: 'huddle_start', args: { goal: 'Stress test it', hats: ['critic', 'finance'], first_take: ['critic'] } };

/** Calls these tools in turn, and repeats the last one. Records what it was sent. */
class Scripted extends BaseChatModel {
  received: string[] = [];
  private callCount = 0;

  constructor(private readonly steps: ToolStep[]) {
    super({});
  }

  _llmType() {
    return 'scripted';
  }

  bindTools() {
    return this;
  }

  async _generate(): Promise<ChatResult> {
    throw new Error('The agent streams.');
  }

  async *_streamResponseChunks(messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
    this.received.push(messages.map((message) => JSON.stringify(message.content)).join('\n'));
    const { name, args } = this.steps[Math.min(this.callCount, this.steps.length - 1)];
    const id = `call-${this.callCount++}`;
    const message = new AIMessageChunk({ content: '', tool_call_chunks: [{ id, name, args: JSON.stringify(args), index: 0 }] });
    yield new ChatGenerationChunk({ text: '', message });
  }
}

const runScripted = (model: Scripted, isHuddleMode = true) =>
  runScope(SCOPE_TASKS[0], { model: 'fake:scripted', resolveModel: () => model, isHuddleMode, timeoutMs: 30_000 });

test('the scope eval answers each round of questions and stops at the proposal', async () => {
  const model = new Scripted([ask('Who is it for?'), ask('Which role first?'), propose]);
  const run = await runScripted(model);
  assert.equal(run.ended, 'proposed', run.error);
  assert.deepEqual(run.rounds, [['Who is it for?'], ['Which role first?']]);
  assert.ok(model.received.at(-1)?.includes(SCOPE_TASKS[0].answer), 'the answer reached the facilitator');
});

test('the scope eval records a proposal made without asking', async () => {
  const run = await runScripted(new Scripted([propose]));
  assert.equal(run.ended, 'proposed', run.error);
  assert.deepEqual(run.rounds, []);
});

test('the scope eval stops a facilitator that keeps asking', async () => {
  const run = await runScripted(new Scripted([ask('And what else?')]));
  assert.equal(run.ended, 'kept-asking', run.error);
  assert.equal(run.rounds.length, MAX_ROUNDS);
});

test('the facilitator gets the scoping rule, and the Huddle mode note only when the mode is on', async () => {
  const modelWithMode = new Scripted([propose]);
  const modelWithoutMode = new Scripted([propose]);
  await Promise.all([runScripted(modelWithMode, true), runScripted(modelWithoutMode, false)]);
  assert.match(modelWithMode.received[0], /Your own guess is not an answer/);
  assert.match(modelWithMode.received[0], /Huddle mode is on for this chat/);
  assert.match(modelWithoutMode.received[0], /Your own guess is not an answer/);
  assert.doesNotMatch(modelWithoutMode.received[0], /Huddle mode is on for this chat/);
});

test('the summary counts who asked, and keeps failed runs out of the share', () => {
  const run: ScopeRun = { task: 'a', model: 'm', isHuddleMode: true, shouldAsk: true, ended: 'proposed', rounds: [], inputTokens: 0, outputTokens: 0 };
  const summary = scopeSummary([run, { ...run, rounds: [['Who?'], ['When?']] }, { ...run, ended: 'error' }]);
  assert.equal(summary, 'open (should ask), Huddle mode on: asked in 1 of 2, 2.0 rounds when it asked, 1 failed');
});
