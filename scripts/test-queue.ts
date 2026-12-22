import assert from 'node:assert/strict';
import { MAX_QUEUED, afterRun, clearQueue, dequeue, emptyQueue, enqueue, nextToSend, resume, type Queued } from '../src/shared/queue';

const m = (id: string): Queued => ({ id, text: id, attachments: [] });
let q = emptyQueue();
q = enqueue(q, m('a'))!;
q = enqueue(q, m('b'))!;
assert.deepEqual(
  q.items.map((i) => i.id),
  ['a', 'b']
);

// Drains in order, only when the agent is idle.
assert.equal(nextToSend(q, 'running'), null);
assert.equal(nextToSend(q, 'approval'), null); // never answers for the user
const n = nextToSend(q, 'idle')!;
assert.equal(n.item.id, 'a');
assert.deepEqual(
  n.rest.items.map((i) => i.id),
  ['b']
);

// Stop or error pauses a non-empty queue; a clean finish does not.
assert.equal(afterRun(q, 'idle').paused, false);
const paused = afterRun(q, 'stopped');
assert.equal(paused.paused, true);
assert.equal(nextToSend(paused, 'idle'), null);
assert.equal(nextToSend(resume(paused), 'idle')!.item.id, 'a');
assert.equal(afterRun(emptyQueue(), 'stopped').paused, false);
assert.equal(afterRun(q, 'error').paused, true);

// Remove one, clear all (clearing lifts the pause).
assert.deepEqual(
  dequeue(q, 'a').items.map((i) => i.id),
  ['b']
);
assert.deepEqual(clearQueue(), emptyQueue());

// Capped.
let full = emptyQueue();
for (let i = 0; i < MAX_QUEUED; i++) {
  full = enqueue(full, m(String(i)))!;
}

assert.equal(enqueue(full, m('x')), null);
console.log('queue ok');
