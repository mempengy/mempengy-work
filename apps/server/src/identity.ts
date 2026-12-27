import { AsyncLocalStorage } from 'node:async_hooks';
import type { ModelAuthorizerUser } from './model-authorizer';

export const requestIdentity = new AsyncLocalStorage<ModelAuthorizerUser>();

export function serverUser(sessionGeneration = 'server'): ModelAuthorizerUser {
  return { issuer: 'single-user-server', id: 'local', sessionGeneration, claims: {} };
}

export function getUser() {
  return requestIdentity.getStore() ?? serverUser();
}
