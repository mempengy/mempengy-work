import { LOCAL_OWNER_ID, runAsOwner } from '@mempengy/core/ownership';

/** A server refuses work with no user behind it, so a test that calls a handler directly says whose call it is. */
export function runAsLocalUser<Result>(work: () => Result): Result {
  return runAsOwner(LOCAL_OWNER_ID, work);
}
