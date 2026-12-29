// What carries messages between servers on one database, for test servers that share a process: in order, and never within the call that
// published. As with a real database, a listener hears with no user and in no transaction of the publisher's.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Notifications } from '@mempengy/core/storage';

export function createMemoryNotifications(): Notifications {
  const listeners = new Map<string, Set<(payload: string) => void>>();

  return {
    maxPayloadBytes: 7000,
    publish: async (channel, payload) => {
      setImmediate(() => listeners.get(channel)?.forEach((listener) => listener(payload)));
    },
    subscribe: (channel, listener) => {
      const inSubscribersContext = AsyncLocalStorage.snapshot();
      const hear = (payload: string) => inSubscribersContext(listener, payload);
      const known = listeners.get(channel) ?? new Set();
      listeners.set(channel, known.add(hear));

      return () => known.delete(hear);
    },
    close: async () => listeners.clear()
  };
}
