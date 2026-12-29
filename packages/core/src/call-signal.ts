// The cancel signal of the call being answered, for the things that can take long (git, search, a model, a command): they end when the
// call is given up, without every function between having to pass the signal on. Where no call set one, nothing changes.
import { AsyncLocalStorage } from 'node:async_hooks';

const calls = new AsyncLocalStorage<AbortSignal | undefined>();

export const runWithCallSignal = <Result>(signal: AbortSignal | undefined, work: () => Result): Result => calls.run(signal, work);

export const currentCallSignal = (): AbortSignal | undefined => calls.getStore();

/** `own` and the call's signal: either one ends the work. */
export function withCallSignal(own: AbortSignal): AbortSignal;
export function withCallSignal(own?: AbortSignal): AbortSignal | undefined;
export function withCallSignal(own?: AbortSignal): AbortSignal | undefined {
  const call = calls.getStore();

  return call && own ? AbortSignal.any([own, call]) : (call ?? own);
}
