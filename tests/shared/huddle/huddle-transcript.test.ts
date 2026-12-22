import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEvent, emptyState } from '../../../src/shared/transcript';
import type { AgentEvent } from '../../../src/shared/events';

const run = (events: AgentEvent[]) => events.reduce((s, ev) => applyEvent(s, ev, 1), emptyState());

test('a huddle start and end are blocks, and the persona text between them is marked as part of the huddle', () => {
  const s = run([
    { type: 'token', ns: [], text: 'Before.' } as AgentEvent,
    { type: 'huddle_marker', at: 'start', huddleId: 'h1' },
    { type: 'token', ns: [], text: 'During.' } as AgentEvent,
    { type: 'huddle_marker', at: 'end', huddleId: 'h1' },
    { type: 'token', ns: [], text: 'After.' } as AgentEvent
  ]);
  const texts = s.blocks.filter((b) => b.kind === 'text') as { text: string; inHuddle?: boolean }[];
  assert.deepEqual(
    texts.map((t) => [t.text, !!t.inHuddle]),
    [
      ['Before.', false],
      ['During.', true],
      ['After.', false]
    ]
  );
  assert.deepEqual(
    s.blocks.filter((b) => b.kind === 'huddle_marker').map((b) => (b as { at: string }).at),
    ['start', 'end']
  );
});

test('a member message is a huddle_post block with its name and mentions', () => {
  const s = run([{ type: 'huddle_post', from: 'member:t2', name: 'Critic', text: 'Check @Legal.', mentions: ['Legal'] }]);
  assert.deepEqual(
    s.blocks.map((b) => [b.kind, (b as { name: string }).name]),
    [['huddle_post', 'Critic']]
  );
});
