import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentEvent } from '../../src/shared/events';
import { applyEvent, emptyState, type TState } from '../../src/shared/transcript';

const todos = (status: 'in_progress' | 'completed'): AgentEvent => ({ type: 'todos', todos: [{ content: 'Read the code', status }] });
const token = (text: string): AgentEvent => ({ type: 'token', ns: [], text });
const end = (reason: 'done' | 'interrupted' | 'stopped'): AgentEvent => ({ type: 'run_end', threadId: 'chat', reason });

const play = (events: AgentEvent[]): TState => events.reduce((state, event) => applyEvent(state, event, 0), emptyState());
const kinds = (state: TState) => state.blocks.map((block) => block.kind);

test('the to-do list ends up at the end of the turn that wrote it', () => {
  const state = play([todos('in_progress'), token('Done.'), end('done')]);
  assert.deepEqual(kinds(state), ['text', 'plan']);
});

test('a later turn that writes to it again brings it along, and one that does not leaves it', () => {
  const first = [todos('in_progress'), token('One.'), end('done')];
  assert.deepEqual(kinds(play([...first, token('Two.'), end('done')])), ['text', 'plan', 'text']);
  assert.deepEqual(kinds(play([...first, token('Two.'), todos('completed'), token('Three.'), end('stopped')])), ['text', 'text', 'plan']);
});

test('a run paused for the user keeps the list where it is until it ends', () => {
  const state = play([todos('in_progress'), token('May I?'), end('interrupted')]);
  assert.deepEqual(kinds(state), ['plan', 'text']);
});

test('a failed run has the list above its error', () => {
  const state = play([todos('in_progress'), token('Trying.'), { type: 'error', message: 'No.' }]);
  assert.deepEqual(kinds(state), ['text', 'plan', 'error']);
});

const list = (...items: [string, 'pending' | 'completed'][]): AgentEvent => ({ type: 'todos', todos: items.map(([content, status]) => ({ content, status })) });
const lists = (state: TState) => state.blocks.flatMap((block) => (block.kind === 'plan' ? [block.todos.map((todo) => todo.content)] : []));

test('a finished list stays in the history when a new one starts in a later turn', () => {
  const state = play([list(['Read', 'completed']), token('Done.'), end('done'), token('Next.'), list(['Write', 'pending']), end('done')]);
  assert.deepEqual(kinds(state), ['text', 'plan', 'text', 'plan']);
  assert.deepEqual(lists(state), [['Read'], ['Write']]);
});

test('a second list in the same run leaves the first where it was finished', () => {
  const state = play([list(['Read', 'completed']), token('Now the rest.'), list(['Write', 'pending']), token('Writing.'), end('done')]);
  assert.deepEqual(kinds(state), ['text', 'plan', 'text', 'plan']);
  assert.deepEqual(lists(state), [['Read'], ['Write']]);
});

test('adding to a finished list carries it on, and so does rewriting one that is not finished', () => {
  assert.deepEqual(lists(play([list(['Read', 'completed']), list(['Read', 'completed'], ['Write', 'pending'])])), [['Read', 'Write']]);
  assert.deepEqual(lists(play([list(['Read', 'pending']), list(['Write', 'pending'])])), [['Write']]);
});
