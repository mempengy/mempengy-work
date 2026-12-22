// The thread a model call is made for. Built chat models are cached and shared between threads, so a provider that
// needs the thread reads it here when the request is sent, not when the model is built.
import { AsyncLocalStorage } from 'node:async_hooks';

const threadStorage = new AsyncLocalStorage<string>();

export function runInThread<TResult>(threadId: string, task: () => TResult): TResult {
  return threadStorage.run(threadId, task);
}

export function getCurrentThreadId(): string | undefined {
  return threadStorage.getStore();
}
