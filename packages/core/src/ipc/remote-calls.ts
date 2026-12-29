// What another server on the same database may ask of this one. It is answered by the user the call is for (docs/user-scopes.md).
import { runAsOwner } from '../ownership';
import type { Deps } from './types';

export interface RemoteAnswer {
  accepts: (method: string) => boolean;
  handle: (method: string, args: unknown[]) => Promise<unknown>;
}

/**
 * Takes on the calls other servers make for `accepts`. An app with several users gives `remoteAnswers` to collect them, since the
 * cluster is served once per process and each call is routed to its user; without it, the cluster is served here.
 */
export function answerRemoteCalls(deps: Pick<Deps, 'cluster' | 'remoteAnswers'>, answer: RemoteAnswer): void {
  if (deps.remoteAnswers) {
    deps.remoteAnswers.push(answer);

    return;
  }

  deps.cluster?.serve((method, args, ownerId) => runAsOwner(ownerId, () => answer.handle(method, args)), answer.accepts);
}
