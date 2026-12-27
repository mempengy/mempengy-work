import assert from 'node:assert/strict';
import { MAX_QUEUED, afterRun, clearQueue, dequeue, emptyQueue, enqueue, nextToSend, resume, type Queued } from '@mempengy/shared/queue';

const queued = (id: string): Queued => ({ id, text: id, attachments: [] });
let queue = emptyQueue();
queue = enqueue(queue, queued('a'))!;
queue = enqueue(queue, queued('b'))!;
assert.deepEqual(
  queue.items.map((i) => i.id),
  ['a', 'b']
);

// Drains in order, only when the agent is idle.
assert.equal(nextToSend(queue, 'running'), null);
assert.equal(nextToSend(queue, 'approval'), null); // never answers for the user
const next = nextToSend(queue, 'idle')!;
assert.equal(next.item.id, 'a');
assert.deepEqual(
  next.rest.items.map((i) => i.id),
  ['b']
);

// Stop or error pauses a non-empty queue; a clean finish does not.
assert.equal(afterRun(queue, 'idle').paused, false);
const paused = afterRun(queue, 'stopped');
assert.equal(paused.paused, true);
assert.equal(nextToSend(paused, 'idle'), null);
assert.equal(nextToSend(resume(paused), 'idle')!.item.id, 'a');
assert.equal(afterRun(emptyQueue(), 'stopped').paused, false);
assert.equal(afterRun(queue, 'error').paused, true);

// Remove one, clear all (clearing lifts the pause).
assert.deepEqual(
  dequeue(queue, 'a').items.map((i) => i.id),
  ['b']
);
assert.deepEqual(clearQueue(), emptyQueue());

// Capped.
let full = emptyQueue();
for (let i = 0; i < MAX_QUEUED; i++) {
  full = enqueue(full, queued(String(i)))!;
}

assert.equal(enqueue(full, queued('x')), null);
console.log('queue ok');
