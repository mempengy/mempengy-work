import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIMessage, createAgent, HumanMessage, ToolMessage } from 'langchain';
import type { BaseMessage } from '@langchain/core/messages';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { fitToolImages, toolImages } from '../../src/main/agent/tool-images';
import { seesImages } from '../../src/shared/vision';

const picture = { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } };
const history = () => [
  new HumanMessage('make a deck'),
  new AIMessage({
    content: '',
    tool_calls: [
      { id: 'a', name: 'office_create', args: {} },
      { id: 'b', name: 'office_find', args: {} }
    ]
  }),
  new ToolMessage({ content: [{ type: 'text', text: 'Created.' }, picture] as never, tool_call_id: 'a', name: 'office_create' }),
  new ToolMessage({ content: 'found', tool_call_id: 'b', name: 'office_find' })
];
const kinds = (message: { _getType: () => string }[]) => message.map((message) => message._getType());

test('an API that refuses pictures in tool results gets them after all the results', () => {
  const messages = history();
  const out = fitToolImages(messages, { vision: true, inToolResults: false });
  assert.deepEqual(kinds(out), ['human', 'ai', 'tool', 'tool', 'human']);
  assert.equal(typeof out[2].content, 'string');
  assert.match(out[2].content as string, /Created\./);
  assert.deepEqual((out[4].content as unknown[])[1], picture);
  assert.ok(Array.isArray(messages[2].content), 'the saved history is not changed');
});

test('a model that cannot see gets a note, and one that takes them in results is left alone', () => {
  const messages = history();
  const blind = fitToolImages(messages, { vision: false, inToolResults: true });
  assert.deepEqual(kinds(blind), ['human', 'ai', 'tool', 'tool']);
  assert.match(blind[2].content as string, /cannot see pictures/);
  assert.equal(fitToolImages(messages, { vision: true, inToolResults: true }), messages);
});

test('vision goes by what the provider reports, then by provider and name', () => {
  for (const model of [
    'anthropic:claude-x',
    'google:gemini-x',
    'openai:gpt-5',
    'openrouter:openai/o3',
    'ollama:llava:13b',
    'opencode-go:glm-4.5v',
    'custom-1:qwen2.5-vl-72b'
  ]) {
    assert.ok(seesImages(model), model);
  }

  for (const model of ['openai:o3-mini', 'openai:gpt-3.5-turbo', 'opencode-go:deepseek-v4-pro', 'ollama:llama3.2', 'custom-1:my-model']) {
    assert.ok(!seesImages(model), model);
  }

  assert.ok(seesImages('custom-1:my-model', true));
  assert.ok(!seesImages('openai:gpt-5', false));
  assert.ok(!seesImages(undefined));
});

test('in a running agent, the model is sent the moved pictures, and is retried without them if it refuses', async () => {
  const sent: string[][] = [];
  let refuse = false;

  class Model extends BaseChatModel {
    _llmType() {
      return 'recording';
    }

    bindTools() {
      return this;
    }

    async _generate(messages: BaseMessage[]) {
      sent.push(messages.map((message) => message.getType()));
      if (refuse && messages.some((message) => JSON.stringify(message.content).includes('image_url'))) {
        throw new Error('400 this model does not support image input');
      }

      return { generations: [{ text: 'ok', message: new AIMessage('ok') }] };
    }
  }

  const agent = createAgent({ model: new Model({}), tools: [], middleware: [toolImages({ vision: true, inToolResults: false })] });
  await agent.invoke({ messages: history() });
  assert.deepEqual(sent.at(-1), ['human', 'ai', 'tool', 'tool', 'human']);
  refuse = true;
  await agent.invoke({ messages: history() });
  assert.deepEqual(sent.at(-1), ['human', 'ai', 'tool', 'tool']);
});
