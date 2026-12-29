import type { RunDeps } from './run-turns';

/** How many turns in a row finished background work may start before the user has to say something. */
export const MAX_WAKES = 10;

/** How long work that has just ended waits, so work that ends together is told together. */
const WAKE_DELAY_MS = 2000;

interface WakeActions {
  /** Whether something ended that the chat's agent has not been told of. */
  hasNews: (threadId: string) => boolean;
  /** Start the turn, if the chat is still free. */
  wake: (threadId: string) => void;
}

/** Which chats start a turn by themselves when their background work ends, when, and how often. */
export class Wakes {
  /** The wake-up each chat has coming. */
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  /** How many turns in a row each chat started by itself. */
  private counts = new Map<string, number>();

  constructor(
    private deps: Pick<RunDeps, 'hooks' | 'wakeDelayMs'>,
    private actions: WakeActions
  ) {}

  /** A feature's own background chats, and the agents it runs, are not woken. */
  canWake(threadId: string): boolean {
    return !this.deps.hooks?.isBackground?.(threadId) && !this.deps.hooks?.options?.(threadId)?.role;
  }

  schedule(threadId: string) {
    const isSpent = (this.counts.get(threadId) ?? 0) >= MAX_WAKES;
    if (this.timers.has(threadId) || isSpent || !this.canWake(threadId) || !this.actions.hasNews(threadId)) {
      return;
    }

    const timer = setTimeout(() => {
      this.timers.delete(threadId);
      this.actions.wake(threadId);
    }, this.deps.wakeDelayMs ?? WAKE_DELAY_MS);
    this.timers.set(threadId, timer);
  }

  hasPending(): boolean {
    return this.timers.size > 0;
  }

  cancel(threadId: string) {
    clearTimeout(this.timers.get(threadId));
    this.timers.delete(threadId);
  }

  /** Drops every wake-up that is on its way. */
  cancelAll() {
    for (const threadId of [...this.timers.keys()]) {
      this.cancel(threadId);
    }
  }

  /** A turn is starting by itself. */
  count(threadId: string) {
    this.counts.set(threadId, (this.counts.get(threadId) ?? 0) + 1);
  }

  /** The user said something: the count starts over. */
  reset(threadId: string) {
    this.counts.delete(threadId);
  }
}
