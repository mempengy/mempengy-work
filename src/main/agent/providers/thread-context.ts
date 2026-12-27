// The thread a model call is made for. Built chat models are cached and shared between threads, so a provider that
// needs the thread reads it here when the request is sent, not when the model is built.
import { AsyncLocalStorage } from 'node:async_hooks';

const threadStorage = new AsyncLocalStorage<{ threadId: string; signal?: AbortSignal }>();

export function runInThread<TResult>(threadId: string, task: () => TResult, signal?: AbortSignal): TResult {
  return threadStorage.run({ threadId, signal }, task);
}

export function getCurrentThreadId(): string | undefined {
  return threadStorage.getStore()?.threadId;
}

export function getRunSignal() {
  return threadStorage.getStore()?.signal;
}
