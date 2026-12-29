import { AsyncLocalStorage } from 'node:async_hooks';
import { currentAudience, LOCAL_OWNER_ID, runAsOwner } from '@mempengy/core/ownership';
import type { ModelAuthorizerUser } from './model-authorizer';

export const requestIdentity = new AsyncLocalStorage<ModelAuthorizerUser>();

export function serverUser(sessionGeneration = 'server'): ModelAuthorizerUser {
  return { issuer: 'single-user-server', id: 'local', sessionGeneration, claims: {} };
}

/**
 * A user known only by who owns the work: a call passed on by another server, or a computer's report, brings no sign-in with it. Nothing
 * is vouched for, so an authorizer that needs claims or credentials refuses.
 */
function userWithoutSession(ownerId: string): ModelAuthorizerUser {
  // A Hub user's ID is `<authenticatorId>:<subject>`.
  return { issuer: ownerId.split(':')[0], id: ownerId, sessionGeneration: 'no-session', claims: {} };
}

/** Who to ask an authorizer as. Never the `local` user for work that is another owner's. */
export function getUser(): ModelAuthorizerUser {
  const signedIn = requestIdentity.getStore();
  const ownerId = currentAudience()?.ownerId;
  if (ownerId === undefined || ownerId === signedIn?.id) {
    return signedIn ?? serverUser();
  }

  return ownerId === LOCAL_OWNER_ID ? serverUser() : userWithoutSession(ownerId);
}

/**
 * Runs `work` as `user`: `getUser()` answers with them, and every database query inside narrows to the rows they own. The single-user
 * server's `local` user owns everything written before the Hub, so nothing changes for it.
 */
export function runAsUser<Result>(user: ModelAuthorizerUser, work: () => Result): Result {
  return requestIdentity.run(user, () => runAsOwner(user.id, work));
}
