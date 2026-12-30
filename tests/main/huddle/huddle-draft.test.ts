import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StreamNormalizer, ThreadStream } from '@mempengy/core/agent/streaming/stream-normalizer';
import type { AgentEvent } from '@mempengy/shared/events';

const chunk = (call: { name?: string; args?: string }) =>
  [[], 'messages', [{ _getType: () => 'ai', content: '', tool_call_chunks: [{ index: 0, ...call }] }, {}]] as never;

const streamedText = { huddle_ask: { text: 'question', to: 'member' } };

test('a huddle message is reported as typing at once, then as its words grow', async () => {
  const events: AgentEvent[] = [];
  const normalizer = new StreamNormalizer({ limit: 1000, thread: new ThreadStream(), streamedText, emit: (e) => events.push(e) });
  normalizer.accept(chunk({ name: 'huddle_ask', args: '{"member":"CFO","question":"Is the ' }));
  await new Promise((resolve) => setTimeout(resolve, 140));
  normalizer.accept(chunk({ args: 'margin right?' }));
  const drafts = events.filter((e) => e.type === 'message_draft') as Extract<AgentEvent, { type: 'message_draft' }>[];
  assert.equal(drafts[0].text, '');
  assert.equal(drafts[drafts.length - 1].text, 'Is the margin right?');
  assert.equal(drafts[drafts.length - 1].to, 'CFO');
});

test('other tools do not make a message draft', () => {
  const events: AgentEvent[] = [];
  const normalizer = new StreamNormalizer({ limit: 1000, thread: new ThreadStream(), streamedText, emit: (e) => events.push(e) });
  normalizer.accept(chunk({ name: 'read_file', args: '{"text":"x"}' }));
  assert.equal(events.filter((e) => e.type === 'message_draft').length, 0);
});
