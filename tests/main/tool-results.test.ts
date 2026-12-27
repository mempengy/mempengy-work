import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIMessage, createAgent, HumanMessage, ToolMessage } from 'langchain';
import type { BaseMessage } from '@langchain/core/messages';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { orderToolResults, toolResultOrder } from '../../src/main/agent/tool-results';

const calls = (...ids: string[]) => new AIMessage({ content: '', tool_calls: ids.map((id) => ({ id, name: 'look', args: {} })) });
const answer = (id: string) => new ToolMessage({ content: `result ${id}`, tool_call_id: id, name: 'look' });
const shape = (messages: { _getType: () => string; tool_call_id?: string }[]) =>
  messages.map((message) => (message._getType() === 'tool' ? `tool:${message.tool_call_id}` : message._getType()));

test('a history that is already in order is returned as it is', () => {
  const messages = [new HumanMessage('go'), calls('a', 'b'), answer('a'), answer('b'), new AIMessage('done')];
  assert.equal(orderToolResults(messages), messages);
});

test('a message between a call and its answers goes after the answers', () => {
  const private_ = new HumanMessage('a private note');
  const messages = [new HumanMessage('go'), calls('a', 'b'), private_, answer('a'), answer('b')];
  const ordered = orderToolResults(messages);
  assert.deepEqual(shape(ordered), ['human', 'ai', 'tool:a', 'tool:b', 'human']);
  assert.equal(ordered[4], private_);
  assert.deepEqual(shape(messages), ['human', 'ai', 'human', 'tool:a', 'tool:b'], 'the saved history is not changed');
});

test('answers come in the order of the calls, with a message passed over kept in place after them', () => {
  const ordered = orderToolResults([calls('a', 'b'), answer('b'), new HumanMessage('note'), answer('a')]);
  assert.deepEqual(shape(ordered), ['ai', 'tool:a', 'tool:b', 'human']);
});

test('a call nobody answered gets an answer that says so, and only the missing one', () => {
  const ordered = orderToolResults([calls('a', 'b'), answer('b'), new HumanMessage('next')]);
  assert.deepEqual(shape(ordered), ['ai', 'tool:a', 'tool:b', 'human']);
  assert.match(String(ordered[1].content), /did not complete/);
  assert.equal((ordered[1] as ToolMessage).status, 'error');
});

test('an answer with no call before it is left out', () => {
  const ordered = orderToolResults([answer('x'), new HumanMessage('go'), calls('a'), answer('a')]);
  assert.deepEqual(shape(ordered), ['human', 'ai', 'tool:a']);
});

test('an answer that comes before its call is not taken for it', () => {
  const ordered = orderToolResults([answer('a'), calls('a')]);
  assert.deepEqual(shape(ordered), ['ai', 'tool:a']);
  assert.match(String(ordered[1].content), /did not complete/);
});

test('in a running agent, the model is sent the answers directly after their call', async () => {
  const sent: string[][] = [];

  class Model extends BaseChatModel {
    _llmType() {
      return 'recording';
    }

    bindTools() {
      return this;
    }

    async _generate(messages: BaseMessage[]) {
      sent.push(shape(messages as never));

      return { generations: [{ text: 'ok', message: new AIMessage('ok') }] };
    }
  }

  const agent = createAgent({ model: new Model({}), tools: [], middleware: [toolResultOrder()] });
  await agent.invoke({ messages: [new HumanMessage('go'), calls('a', 'b'), new HumanMessage('a private note'), answer('a'), answer('b')] });
  assert.deepEqual(sent.at(-1), ['human', 'ai', 'tool:a', 'tool:b', 'human']);
});
