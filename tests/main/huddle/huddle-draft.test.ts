import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StreamNormalizer, ThreadStream } from '../../../src/main/agent/stream-normalizer';
import type { AgentEvent } from '../../../src/shared/events';

const chunk = (c: { name?: string; args?: string }) =>
  [[], 'messages', [{ _getType: () => 'ai', content: '', tool_call_chunks: [{ index: 0, ...c }] }, {}]] as never;

test('a huddle message is reported as typing at once, then as its words grow', async () => {
  const events: AgentEvent[] = [];
  const n = new StreamNormalizer({ limit: 1000, thread: new ThreadStream(), emit: (e) => events.push(e) });
  n.accept(chunk({ name: 'huddle_ask', args: '{"member":"CFO","question":"Is the ' }));
  await new Promise((r) => setTimeout(r, 140));
  n.accept(chunk({ args: 'margin right?' }));
  const drafts = events.filter((e) => e.type === 'huddle_draft') as Extract<AgentEvent, { type: 'huddle_draft' }>[];
  assert.equal(drafts[0].text, '');
  assert.equal(drafts[drafts.length - 1].text, 'Is the margin right?');
  assert.equal(drafts[drafts.length - 1].to, 'CFO');
});

test('other tools do not make a huddle draft', () => {
  const events: AgentEvent[] = [];
  const n = new StreamNormalizer({ limit: 1000, thread: new ThreadStream(), emit: (e) => events.push(e) });
  n.accept(chunk({ name: 'read_file', args: '{"text":"x"}' }));
  assert.equal(events.filter((e) => e.type === 'huddle_draft').length, 0);
});
