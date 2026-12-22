import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEvent, emptyState } from '../../../src/shared/transcript';
import type { AgentEvent } from '../../../src/shared/events';

const run = (events: AgentEvent[]) => events.reduce((state, ev) => applyEvent(state, ev, 1), emptyState());

test('a huddle start and end are blocks, and the persona text between them is marked as part of the huddle', () => {
  const block = run([
    { type: 'token', ns: [], text: 'Before.' } as AgentEvent,
    { type: 'huddle_marker', at: 'start', huddleId: 'h1' },
    { type: 'token', ns: [], text: 'During.' } as AgentEvent,
    { type: 'huddle_marker', at: 'end', huddleId: 'h1' },
    { type: 'token', ns: [], text: 'After.' } as AgentEvent
  ]);
  const texts = block.blocks.filter((block) => block.kind === 'text') as { text: string; inHuddle?: boolean }[];
  assert.deepEqual(
    texts.map((entry) => [entry.text, !!entry.inHuddle]),
    [
      ['Before.', false],
      ['During.', true],
      ['After.', false]
    ]
  );
  assert.deepEqual(
    block.blocks.filter((block) => block.kind === 'huddle_marker').map((block) => (block as { at: string }).at),
    ['start', 'end']
  );
});

test('a member message is a huddle_post block with its name and mentions', () => {
  const state = run([{ type: 'huddle_post', from: 'member:t2', name: 'Critic', text: 'Check @Legal.', mentions: ['Legal'] }]);
  assert.deepEqual(
    state.blocks.map((block) => [block.kind, (block as { name: string }).name]),
    [['huddle_post', 'Critic']]
  );
});
