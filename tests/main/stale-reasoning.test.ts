import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import type { BaseMessage } from '@langchain/core/messages';
import { Command } from '@langchain/langgraph';
import { clearOldResults } from '@mempengy/core/agent/clear-results';
import { continuationContext, continuationMessages, persistContinuationSummary } from '@mempengy/core/agent/context';
import { AnthropicProvider, THINKING_BINDING_BETA } from '@mempengy/core/agent/providers/anthropic';
import { dropStaleReasoning, PRINT_KEY } from '@mempengy/core/agent/stale-reasoning';

const SYSTEM = 'You write code.';
const TOOLS = [{ name: 'read_file', description: 'Reads a file.' }];

const thinking = (note: string) => ({ type: 'thinking', thinking: note, signature: `signed-${note}` });

/** A reply with reasoning and a call, stamped as the model call would stamp it after `before`. */
function reply(before: BaseMessage[], note: string, callId: string, tools: readonly unknown[] = TOOLS): AIMessage {
  const { print } = dropStaleReasoning(SYSTEM, tools, before);

  return new AIMessage({
    content: [thinking(note), { type: 'text', text: `reading ${callId}` }],
    tool_calls: [{ id: callId, name: 'read_file', args: { path: `${callId}.ts` } }],
    response_metadata: { [PRINT_KEY]: print }
  });
}

const result = (callId: string, text = 'x'.repeat(800)) => new ToolMessage({ content: text, tool_call_id: callId, name: 'read_file' });

const hasThinking = (message: BaseMessage) => Array.isArray(message.content) && message.content.some((part) => (part as { type?: string }).type === 'thinking');

/** Three rounds of reply and result, each reply stamped against the history before it. */
function threeRounds(): BaseMessage[] {
  const history: BaseMessage[] = [new HumanMessage('fix the bug')];
  for (const callId of ['a', 'b', 'c']) {
    history.push(reply(history, `think-${callId}`, callId), result(callId));
  }

  return history;
}

test('an unchanged history is sent with all its reasoning', () => {
  const history = threeRounds();
  const { messages } = dropStaleReasoning(SYSTEM, TOOLS, history);

  assert.equal(messages, history);
});

test('when an earlier result changes, only the replies between it and the change lose their reasoning', () => {
  const history = threeRounds();
  // The first result is cleared after the second and third replies were written while it was whole. The first reply came before it.
  const view = history.slice();
  view[2] = new ToolMessage({ content: '[cleared]', tool_call_id: 'a', name: 'read_file' });
  const { messages: afterChange } = dropStaleReasoning(SYSTEM, TOOLS, view);
  // A reply written after the change, on the history as it was sent then.
  view.push(reply(afterChange, 'think-d', 'd'));
  const { messages } = dropStaleReasoning(SYSTEM, TOOLS, view);

  assert.deepEqual(messages.map(hasThinking), [false, true, false, false, false, false, false, true]);
  const second = messages[3] as AIMessage;
  assert.equal(second.tool_calls?.[0]?.id, 'b');
  assert.deepEqual(second.content, [{ type: 'text', text: 'reading b' }]);
});

test('a change to the tools or the system prompt leaves every earlier reply without reasoning', () => {
  const history = threeRounds();
  const withMoreTools = dropStaleReasoning(SYSTEM, [...TOOLS, { name: 'bash', description: 'Runs a command.' }], history);
  const withOtherPrompt = dropStaleReasoning(`${SYSTEM} Be brief.`, TOOLS, history);

  for (const { messages } of [withMoreTools, withOtherPrompt]) {
    assert.equal(messages.some(hasThinking), false);
  }
});

test('the order of the tools, the order of keys and cache markers change nothing', () => {
  const tools = [
    { name: 'read_file', description: 'Reads a file.' },
    { name: 'bash', description: 'Runs a command.' }
  ];
  const history: BaseMessage[] = [new HumanMessage({ content: [{ type: 'text', text: 'go' }] })];
  history.push(reply(history, 'one', 'a', tools), result('a'));
  history.push(reply(history, 'two', 'b', tools));
  const view = history.slice();
  view[0] = new HumanMessage({ content: [{ text: 'go', type: 'text', cache_control: { type: 'ephemeral' } }] });
  const { messages } = dropStaleReasoning(SYSTEM, [...tools].reverse(), view);

  assert.equal(messages, view);
});

test('a reply with reasoning saved before stamps existed counts as changed; one without reasoning is let be', () => {
  const unstamped = new AIMessage({ content: [thinking('old'), { type: 'text', text: 'hi' }] });
  const plain = new AIMessage('a refusal the harness wrote itself');
  const history: BaseMessage[] = [new HumanMessage('hi'), unstamped, new HumanMessage('more'), plain, new HumanMessage('again')];
  history.push(reply(history, 'new', 'a'));
  const { messages } = dropStaleReasoning(SYSTEM, TOOLS, history);

  assert.deepEqual(messages.map(hasThinking), [false, false, false, false, false, true]);
  assert.equal(messages[3], plain);
});

/** The note of the reasoning each reply carries as sent, and of the one sent before it. */
function reasoningChain(messages: BaseMessage[]): { note: string; previous: string | undefined }[] {
  const chain: { note: string; previous: string | undefined }[] = [];
  for (const message of messages) {
    const part = Array.isArray(message.content) ? message.content.find((item) => (item as { type?: string }).type === 'thinking') : undefined;
    if (part) {
      chain.push({ note: (part as unknown as { thinking: string }).thinking, previous: chain.at(-1)?.note });
    }
  }

  return chain;
}

test('with old results cleared as the chat grows, every reasoning that is sent follows what it, and the reasoning before it, were written after', () => {
  const state: BaseMessage[] = [new HumanMessage('refactor the module')];
  // For each reply, the reasoning that was sent before it when it was written.
  const previousWhenWritten = new Map<string, string | undefined>();
  let kept = 0;
  let dropped = 0;
  for (let round = 0; round < 40; round++) {
    // The view a call sends: old results cleared, in steps, as the real harness does.
    const view = clearOldResults(state, 4) as BaseMessage[];
    const { messages, print } = dropStaleReasoning(SYSTEM, TOOLS, view);
    messages.forEach((message, i) => {
      if (!AIMessage.isInstance(message) || !hasThinking(message)) {
        return;
      }

      // The fingerprint of what this reply is sent after now is the one it was written after.
      assert.equal(dropStaleReasoning(SYSTEM, TOOLS, messages.slice(0, i)).print, message.response_metadata[PRINT_KEY]);
    });
    for (const { note, previous } of reasoningChain(messages)) {
      assert.equal(previous, previousWhenWritten.get(note), `the reasoning before ${note} is the one it followed when written`);
    }

    kept += messages.filter(hasThinking).length;
    dropped += view.filter(hasThinking).length - messages.filter(hasThinking).length;
    const note = `round-${round}`;
    previousWhenWritten.set(note, reasoningChain(messages).at(-1)?.note);
    const answer = new AIMessage({
      content: [thinking(note), { type: 'text', text: 'next' }],
      tool_calls: [{ id: `call-${round}`, name: 'read_file', args: { path: `file-${round}.ts` } }],
      response_metadata: { [PRINT_KEY]: print }
    });
    state.push(answer, result(`call-${round}`));
  }

  assert.ok(kept > 0, 'reasoning written since the last clearing is kept');
  assert.ok(dropped > 0, 'reasoning written before a clearing is left out');
});

test('the request that makes a summary sends it in the same form as every request after it', () => {
  const summary = new HumanMessage({
    content: 'Here is a summary of the conversation to date:\n\nWork so far.',
    additional_kwargs: { lc_source: 'summarization' }
  });
  const tail = [new AIMessage('carry on'), new HumanMessage('next')];
  const block = continuationContext([new HumanMessage('keep the public API as it is')], 16_000);

  const first = continuationMessages([summary, ...tail], block);
  const saved = persistContinuationSummary(new Command({ update: { _summarizationEvent: { summaryMessage: summary, cutoffIndex: 3 } } }), block) as Command;
  const savedSummary = (saved.update as { _summarizationEvent: { summaryMessage: HumanMessage } })._summarizationEvent.summaryMessage;
  const later = continuationMessages([savedSummary, ...tail], block);

  assert.equal(first.length, later.length);
  assert.equal((first[0] as HumanMessage).content, (later[0] as HumanMessage).content);
  assert.equal(first[1], tail[0]);
});

/** What the Anthropic provider sends for a model, through a fetch that never leaves the machine. */
async function sentFor(modelId: string): Promise<{ beta: string | null; thinking: unknown }> {
  let sent: { beta: string | null; thinking: unknown } | undefined;
  const fetchStub = (async (_input: unknown, init?: RequestInit) => {
    sent = { beta: new Headers(init?.headers).get('anthropic-beta'), thinking: (JSON.parse(String(init?.body)) as { thinking?: unknown }).thinking };
    const body = {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: modelId,
      content: [{ type: 'text', text: 'hi' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 }
    };

    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const model = (await new AnthropicProvider().createChatModel(modelId, 'medium', { apiKey: 'test-key', fetch: fetchStub })) as unknown as {
    invoke: (messages: BaseMessage[]) => Promise<unknown>;
  };
  await model.invoke([new HumanMessage('hello')]);
  assert.ok(sent, 'a request was sent');

  return sent;
}

test('on models that check reasoning against history, Anthropic is asked to drop stale reasoning instead of refusing', async () => {
  for (const modelId of ['claude-opus-5-6', 'claude-sonnet-5-5', 'claude-fable-5-2']) {
    const sent = await sentFor(modelId);
    assert.equal(sent.beta, THINKING_BINDING_BETA, modelId);
    assert.deepEqual(sent.thinking, { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } }, modelId);
  }

  for (const modelId of ['claude-opus-4-8', 'claude-opus-5', 'claude-haiku-5-5']) {
    const sent = await sentFor(modelId);
    assert.equal(sent.beta, null, modelId);
    assert.equal(sent.thinking, undefined, modelId);
  }
});
