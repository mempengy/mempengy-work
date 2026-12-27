// The lease of the run this code is part of. Kept apart from the lease store so that what only needs to carry it (a request to compute)
// does not load the database.
import { AsyncLocalStorage } from 'node:async_hooks';

export interface RunLease {
  threadId: string;
  epoch: number;
}

const current = new AsyncLocalStorage<RunLease>();

/** The lease of the run this code is part of, when there is one. */
export const currentLease = (): RunLease | undefined => current.getStore();

/** Runs `work` as part of a run that holds `lease`: its writes carry the epoch, and requests to compute carry it too. */
export const runWithLease = <Result>(lease: RunLease, work: () => Result): Result => current.run(lease, work);
