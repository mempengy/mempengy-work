// How people sign in to a server, whichever design it runs: a token for one person, or the Hub.
import type { PersonIdentities } from '@mempengy/core/provisioning/identities';
import type { HubConfig } from './hub/config';
import { createHubAuth } from './hub/registry';
import type { HttpServerOptions } from './http-server';

export function hubFactory(config: HubConfig | undefined, identities?: PersonIdentities): HttpServerOptions['createHub'] {
  return config ? (auth) => createHubAuth({ config, auth, sessionKey: process.env['PENGY_SESSION_KEY'], identities }) : undefined;
}

export function printAccess(url: string, token: string, hubConfig: HubConfig | undefined): void {
  if (hubConfig) {
    console.log(`[mempengy-server] Hub sign-in at ${hubConfig.publicUrl ?? url}/auth/login`);

    return;
  }

  console.log(`[mempengy-server] Open in browser: ${url}/?token=${token}`);
  console.log(`[mempengy-server] Dev token: ${token}`);
}
