import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEvent, emptyState } from '@mempengy/shared/transcript';
import type { AgentEvent } from '@mempengy/shared/events';
import { huddleBlockOf } from '@mempengy/shared/features/huddle/common/blocks';
import { toFeatureEvent } from '@mempengy/shared/features/huddle/common/events';

const run = (events: AgentEvent[]) => events.reduce((state, ev) => applyEvent(state, ev, 1), emptyState());

test('a huddle start and end are blocks, and the persona text between them is marked as part of the huddle', () => {
  const block = run([
    { type: 'token', ns: [], text: 'Before.' } as AgentEvent,
    toFeatureEvent({ type: 'huddle_marker', at: 'start', huddleId: 'h1' }),
    { type: 'token', ns: [], text: 'During.' } as AgentEvent,
    toFeatureEvent({ type: 'huddle_marker', at: 'end', huddleId: 'h1' }),
    { type: 'token', ns: [], text: 'After.' } as AgentEvent
  ]);
  const texts = block.blocks.filter((block) => block.kind === 'text') as { text: string; inFeature?: string }[];
  assert.deepEqual(
    texts.map((entry) => [entry.text, !!entry.inFeature]),
    [
      ['Before.', false],
      ['During.', true],
      ['After.', false]
    ]
  );
  assert.deepEqual(
    block.blocks.flatMap((entry) => {
      const own = huddleBlockOf(entry);

      return own?.kind === 'huddle_marker' ? [own.at] : [];
    }),
    ['start', 'end']
  );
});

test('a member message is a huddle post block with its name and mentions', () => {
  const state = run([toFeatureEvent({ type: 'huddle_post', from: 'agent:t2', name: 'Critic', text: 'Check @Legal.', mentions: ['Legal'] })]);
  assert.deepEqual(
    state.blocks.map((block) => {
      const own = huddleBlockOf(block);

      return [own?.kind, own?.kind === 'huddle_post' ? own.name : ''];
    }),
    [['huddle_post', 'Critic']]
  );
});

test('an event of a kind an older version saved shows nothing, and the chat still loads', () => {
  const state = run([
    { type: 'token', ns: [], text: 'Hello.' } as AgentEvent,
    { type: 'huddle_post', from: 'member:t2', name: 'Critic', text: 'Old.', mentions: [] } as unknown as AgentEvent,
    { type: 'token', ns: [], text: ' More.' } as AgentEvent
  ]);
  assert.deepEqual(
    state.blocks.map((block) => block.kind),
    ['text']
  );
});

test('what describes the moment is no block, and the huddle marker turns the session on and off', () => {
  const state = run([toFeatureEvent({ type: 'huddle_replying', names: ['Critic'] }), toFeatureEvent({ type: 'huddle_marker', at: 'start', huddleId: 'h1' })]);
  assert.deepEqual(
    state.blocks.map((block) => block.kind),
    ['feature']
  );
  assert.equal(state.inFeature, 'huddle');
  assert.equal(
    run([toFeatureEvent({ type: 'huddle_marker', at: 'start', huddleId: 'h1' }), toFeatureEvent({ type: 'huddle_marker', at: 'end', huddleId: 'h1' })])
      .inFeature,
    undefined
  );
});

test('a post says what it holds for the tools that read a chat', () => {
  assert.equal(toFeatureEvent({ type: 'huddle_post', from: 'agent:t2', name: 'Critic', text: ' Thin. ', mentions: [] }).say, '[Critic]: Thin.');
});
