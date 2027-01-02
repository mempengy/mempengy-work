import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AIMessage, ToolMessage } from '@langchain/core/messages';
import { StreamNormalizer, ThreadStream } from '@mempengy/core/agent/streaming/stream-normalizer';
import type { AgentEvent } from '@mempengy/shared/events';

/** Runs one `bash` call that ends with `artifact` and `status`, and returns what the chat is told about its end. */
function toolEnd(artifact: unknown, status: 'success' | 'error' = 'success', name = 'bash'): AgentEvent & { type: 'tool_end' } {
  const events: AgentEvent[] = [];
  const normalizer = new StreamNormalizer({ limit: 100, limitOf: () => 100, thread: new ThreadStream(), emit: (event) => events.push(event) });
  normalizer.accept([
    [],
    'updates',
    { model_request: { messages: [new AIMessage({ content: '', tool_calls: [{ id: 'call-1', name, args: { command: 'x' } }] })] } }
  ]);
  normalizer.accept([[], 'updates', { tools: { messages: [new ToolMessage({ content: 'output', tool_call_id: 'call-1', name, status, artifact })] } }]);

  return events.find((event): event is AgentEvent & { type: 'tool_end' } => event.type === 'tool_end')!;
}

const ran = (exitCode: number | null, more: Record<string, unknown> = {}) => ({
  shellOutcome: { exitCode, truncated: false, cancelled: false, executed: true, unsandboxed: false, ...more }
});

test('a command that failed shows as an error in the chat, and one that worked does not', () => {
  assert.equal(toolEnd(ran(1)).error, true);
  assert.equal(toolEnd(ran(127)).error, true);
  assert.equal(toolEnd(ran(0)).error, false);
});

test('a command that never ran shows as an error', () => {
  assert.equal(toolEnd(ran(null, { executed: false })).error, true);
});

test('a command cut off by head, or stopped by the person, is not shown as an error', () => {
  assert.equal(toolEnd(ran(141)).error, false);
  assert.equal(toolEnd(ran(null, { cancelled: true })).error, false);
});

test('a tool that says it failed still shows as an error, and a tool with no shell outcome as before', () => {
  assert.equal(toolEnd(undefined, 'error', 'read_file').error, true);
  assert.equal(toolEnd(undefined, 'success', 'read_file').error, false);
});
