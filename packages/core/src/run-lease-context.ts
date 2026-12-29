// The lease of the run this code is part of. Kept apart from the lease store so that what only needs to carry it (a request to compute)
// does not load the database.
import { AsyncLocalStorage } from 'node:async_hooks';

export interface RunLease {
  threadId: string;
  epoch: number;
}

/** The chat's run is held by another process, which has renewed its lease recently enough. */
export class LeaseHeldError extends Error {
  override readonly name = 'LeaseHeldError';

  constructor(
    readonly threadId: string,
    readonly expiresAt: number
  ) {
    super('This chat is being run by another server right now. Try again in a moment.');
  }
}

/** The run's lease was taken over (or could not be renewed): it must stop and write nothing more. */
export class LeaseLostError extends Error {
  override readonly name = 'LeaseLostError';

  constructor(readonly threadId: string) {
    super('Another server has taken over this chat, so this run stopped.');
  }
}

const current = new AsyncLocalStorage<RunLease>();

/** The lease of the run this code is part of, when there is one. */
export const currentLease = (): RunLease | undefined => current.getStore();

/** Runs `work` as part of a run that holds `lease`: its writes carry the epoch, and requests to compute carry it too. */
export const runWithLease = <Result>(lease: RunLease, work: () => Result): Result => current.run(lease, work);

/** Runs `work` as part of no run, whatever the caller is part of. */
export const runWithoutLease = <Result>(work: () => Result): Result => current.exit(work);
