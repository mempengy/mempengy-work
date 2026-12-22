// Messages typed while the agent is busy: handed to the run at its next step, or sent when it ends. Pure transitions, so the rules are tested without a UI.
import type { Attachment } from './attachments';

export const MAX_QUEUED = 10;

export interface Queued {
  id: string;
  text: string;
  attachments: Attachment[];
}
/** `paused` holds the queue after a stop or an error, until the user resumes it or clears it. */
export interface Queue {
  items: Queued[];
  paused: boolean;
}
export const emptyQueue = (): Queue => ({ items: [], paused: false });

/** Add a message at the end. Returns null when the queue is full. */
export function enqueue(q: Queue, item: Queued): Queue | null {
  return q.items.length >= MAX_QUEUED ? null : { ...q, items: [...q.items, item] };
}

/** Take one message out, whatever its place. A paused queue stays paused. */
export function take(q: Queue, id: string): { item: Queued; rest: Queue } | null {
  const item = q.items.find((i) => i.id === id);

  return item ? { item, rest: dequeue(q, id) } : null;
}

export const dequeue = (q: Queue, id: string): Queue => ({ ...q, items: q.items.filter((i) => i.id !== id) });

/** Clearing also lifts a pause: nothing is left to hold. */
export const clearQueue = (): Queue => emptyQueue();

export const resume = (q: Queue): Queue => ({ ...q, paused: false });

/** What the run ending as `status` does to the queue: a stop or error pauses it, a clean finish leaves it to drain. */
export function afterRun(q: Queue, status: 'idle' | 'stopped' | 'error' | 'approval' | 'running'): Queue {
  return q.items.length && (status === 'stopped' || status === 'error') ? { ...q, paused: true } : q;
}

/** The message to send next, if the agent is free and the queue is not paused. */
export function nextToSend(q: Queue, status: string): { item: Queued; rest: Queue } | null {
  if (q.paused || status !== 'idle' || !q.items.length) {
    return null;
  }

  return { item: q.items[0], rest: { ...q, items: q.items.slice(1) } };
}
