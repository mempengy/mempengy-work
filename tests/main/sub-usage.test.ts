import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIMessage } from '@langchain/core/messages';
import { StreamNormalizer, ThreadStream } from '@mempengy/core/agent/streaming/stream-normalizer';
import type { AgentEvent } from '@mempengy/shared/events';

const answered = (input: number) => ({
  model_request: { messages: [new AIMessage({ content: 'ok', usage_metadata: { input_tokens: input, output_tokens: 1, total_tokens: input + 1 } })] }
});

test('a sub-agent’s model call is reported against its own model’s window', () => {
  const events: AgentEvent[] = [];
  const thread = new ThreadStream();
  const normalizer = new StreamNormalizer({ limit: 100, limitOf: () => 50, thread, emit: (event) => events.push(event) });
  normalizer.accept([[], 'tasks', { id: 'x', name: 'tools', input: { lg_tool_call: { id: 'call' } } }]);
  normalizer.accept([['tools:x'], 'custom', { subModel: { task: 'call', model: 'p:small' } }]);
  normalizer.accept([['tools:x'], 'updates', answered(7)]);
  normalizer.accept([[], 'updates', answered(9)]);

  assert.deepEqual(
    events.filter((event) => event.type === 'usage' || event.type === 'sub_usage'),
    [
      { type: 'sub_usage', task: 'call', input: 7, limit: 50 },
      { type: 'usage', input: 9, limit: 100 }
    ]
  );
});
