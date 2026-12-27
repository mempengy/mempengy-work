import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitTranscript } from '../../src/renderer/src/components/chat/split-transcript';
import type { Block } from '../../src/shared/transcript';

const user: Block = { id: 1, kind: 'user', text: 'Go' };
const call: Block = { id: 2, kind: 'tool', callId: 'c1', name: 'read_file', args: {}, state: 'done', sub: false };
const reply: Block = { id: 3, kind: 'text', text: 'Read it.', streaming: false };
const thought: Block = { id: 4, kind: 'thought', text: 'Next', streaming: true, startedAt: 0 };
const todos: Block = { id: 5, kind: 'plan', todos: [], isCurrent: true };
const approved: Block = { id: 6, kind: 'approval', requests: [], status: 'approved' };
const pending: Block = { id: 7, kind: 'approval', requests: [], status: 'pending' };
const planAsk: Block = {
  id: 8,
  kind: 'ask',
  callId: 'p1',
  questions: [{ header: 'Plan', question: 'Do it', options: [], multiSelect: false, isPlanApproval: true }],
  status: 'pending'
};
const question: Block = { ...planAsk, id: 9, questions: [{ header: 'Name', question: 'Which?', options: [], multiSelect: false }] };

test('the thoughts and calls under way are the tail, under the to-do list', () => {
  const split = splitTranscript([user, call, reply, todos, call, approved, thought], 'running');
  assert.deepEqual(split.history, [user, call, reply]);
  assert.equal(split.todos, todos);
  assert.deepEqual(split.tail, { kind: 'activity', items: [call, thought] });
});

test('a group goes into the history once a reply follows it', () => {
  const split = splitTranscript([user, todos, call, reply], 'running');
  assert.deepEqual(split.history, [user, call, reply]);
  assert.deepEqual(split.tail, { kind: 'status' });
});

test('a card the run waits on is last', () => {
  for (const card of [pending, planAsk]) {
    const split = splitTranscript([user, todos, call, card], 'approval');
    assert.deepEqual(split.history, [user, call]);
    assert.equal(split.todos, todos);
    assert.deepEqual(split.tail, { kind: 'decision', block: card });
  }
});

test('an ordinary question has no tail: it is docked above the message box', () => {
  assert.equal(splitTranscript([user, question], 'approval').tail, null);
});

test('a finished run is all history', () => {
  const blocks = [user, call, todos];
  assert.deepEqual(splitTranscript(blocks, 'idle'), { history: blocks, tail: null });
});

test('a chat that shows who is working itself has no tail', () => {
  const split = splitTranscript([user, call], 'running', true);
  assert.deepEqual(split.history, [user, call]);
  assert.equal(split.tail, null);
});
