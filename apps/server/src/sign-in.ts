// How people sign in to a server: a token for one person, or the Hub.
import type { HubConfig } from './hub/config';
import { createHubAuth } from './hub/registry';
import { deriveSessionKey } from './hub/secret-box';
import type { HttpServerOptions } from './http-server';
import type { ServerState } from './state';

export function hubFactory(config: HubConfig | undefined, state?: Pick<ServerState, 'loginState' | 'cacheFor'>): HttpServerOptions['createHub'] {
  if (!config) {
    return undefined;
  }

  return (auth) => {
    const explicitSessionKey = process.env['PENGY_SESSION_KEY']?.trim();
    const secretKey = process.env['PENGY_SECRET_KEY']?.trim();
    const sessionKey = explicitSessionKey || (secretKey ? deriveSessionKey(secretKey) : undefined);

    return createHubAuth({
      config,
      auth,
      sessionKey,
      loginState: state?.loginState,
      cacheFor: state?.cacheFor
    });
  };
}

export function printAccess(url: string, token: string, hubConfig: HubConfig | undefined): void {
  if (hubConfig) {
    console.log(`[mempengy-server] Hub sign-in at ${hubConfig.publicUrl ?? url}/auth/login`);

    return;
  }

  console.log(`[mempengy-server] Open in browser: ${url}/?token=${token}`);
  console.log(`[mempengy-server] Dev token: ${token}`);
}
