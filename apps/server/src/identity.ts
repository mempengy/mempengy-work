import { AsyncLocalStorage } from 'node:async_hooks';
import { runAsOwner } from '@mempengy/core/ownership';
import type { ModelAuthorizerUser } from './model-authorizer';

export const requestIdentity = new AsyncLocalStorage<ModelAuthorizerUser>();

export function serverUser(sessionGeneration = 'server'): ModelAuthorizerUser {
  return { issuer: 'single-user-server', id: 'local', sessionGeneration, claims: {} };
}

export function getUser() {
  return requestIdentity.getStore() ?? serverUser();
}

/**
 * Runs `work` as `user`: `getUser()` answers with them, and every database query inside narrows to the rows they own. The single-user
 * server's `local` user owns everything written before the Hub, so nothing changes for it.
 */
export function runAsUser<Result>(user: ModelAuthorizerUser, work: () => Result): Result {
  return requestIdentity.run(user, () => runAsOwner(user.id, work));
}
