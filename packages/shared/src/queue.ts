// Messages typed while the agent is busy: handed to the run at its next step, or sent when it ends. Pure transitions, so the rules are tested without a UI.
import type { Attachment } from './attachments';

export const MAX_QUEUED = 10;

export interface Queued {
  id: string;
  text: string;
  attachments: Attachment[];
  /** The `task` call of the sub-agent this is for. Without it, the message is for the chat's agent. */
  to?: string;
}
/** `paused` holds the queue after a stop or an error, until the user resumes it or clears it. */
export interface Queue {
  items: Queued[];
  paused: boolean;
}
export const emptyQueue = (): Queue => ({ items: [], paused: false });

/** Add a message at the end. Returns null when the queue is full. */
export function enqueue(queue: Queue, item: Queued): Queue | null {
  return queue.items.length >= MAX_QUEUED ? null : { ...queue, items: [...queue.items, item] };
}

/** Take one message out, whatever its place. A paused queue stays paused. */
export function take(queue: Queue, id: string): { item: Queued; rest: Queue } | null {
  const item = queue.items.find((i) => i.id === id);

  return item ? { item, rest: dequeue(queue, id) } : null;
}

export const dequeue = (queue: Queue, id: string): Queue => ({ ...queue, items: queue.items.filter((i) => i.id !== id) });

/** Clearing also lifts a pause: nothing is left to hold. */
export const clearQueue = (): Queue => emptyQueue();

/** Make a sub-agent's message one for the chat's agent. */
export const release = (queue: Queue, id: string): Queue => ({
  ...queue,
  items: queue.items.map((item) => (item.id === id ? { ...item, to: undefined } : item))
});

export const resume = (queue: Queue): Queue => ({ ...queue, paused: false });

/** Move one waiting message to `position` (front by default) and lift any pause so it runs next. Null when it is gone. */
export function promote(queue: Queue, id: string, position = 0): Queue | null {
  const taken = take(queue, id);
  if (!taken) {
    return null;
  }

  const index = Math.min(Math.max(0, position), taken.rest.items.length);
  const items = [...taken.rest.items.slice(0, index), taken.item, ...taken.rest.items.slice(index)];

  return { items, paused: false };
}

/** The messages for the chat's agent: one for a sub-agent is never sent as the chat's next message by itself. */
export const forChat = (queue: Queue): Queued[] => queue.items.filter((item) => !item.to);

/** What the run ending as `status` does to the queue: a stop or error pauses it, a clean finish leaves it to drain. */
export function afterRun(queue: Queue, status: 'idle' | 'stopped' | 'error' | 'approval' | 'running'): Queue {
  return forChat(queue).length && (status === 'stopped' || status === 'error') ? { ...queue, paused: true } : queue;
}

/** The message to send next, if the agent is free and the queue is not paused. */
export function nextToSend(queue: Queue, status: string): { item: Queued; rest: Queue } | null {
  const [item] = forChat(queue);
  if (queue.paused || status !== 'idle' || !item) {
    return null;
  }

  return { item, rest: dequeue(queue, item.id) };
}
