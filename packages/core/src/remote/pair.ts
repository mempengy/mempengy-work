import { randomUUID } from 'node:crypto';
import { buildPkceAuthorizeUrl, exchangePkceCode, generatePkcePair, listenForPkceCallback } from '../agent/providers/auth/pkce';
import type { HostDiscovery } from '@mempengy/shared/transport';
import { HOST_CAPABILITIES, type HostCapability } from '@mempengy/shared/places';
import { manifests } from '@mempengy/shared/features/registry';
import { remoteOrigin } from './hosts';
import { cloudFetch } from './cloud-fetch';

export interface PairingRequest {
  server: string;
  code: string;
}

/** Parse only the expected deep-link form, with no embedded host credentials. */
export function parsePairingLink(value: string): PairingRequest {
  const link = new URL(value);
  if (link.protocol !== 'mempengy:' || link.hostname !== 'connect' || (link.pathname && link.pathname !== '/') || link.hash) {
    throw new Error('Invalid connection link');
  }

  if (
    [...link.searchParams.keys()].some((key) => key !== 'server' && key !== 'code') ||
    link.searchParams.getAll('server').length !== 1 ||
    link.searchParams.getAll('code').length !== 1
  ) {
    throw new Error('Invalid connection link');
  }

  const server = remoteOrigin(link.searchParams.get('server') ?? '');
  const code = link.searchParams.get('code') ?? '';
  if (!server.startsWith('https://') || !/^[a-zA-Z0-9_-]{43}$/.test(code)) {
    throw new Error('Invalid connection link');
  }

  return { server, code };
}

export async function discoverRemoteHost(server: string): Promise<HostDiscovery> {
  const response = await cloudFetch(`${remoteOrigin(server)}/.well-known/mempengy`, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!response.ok) {
    throw new Error('Could not discover this cloud');
  }

  const value: unknown = await response.json();
  if (!value || typeof value !== 'object') {
    throw new Error('Invalid cloud discovery response');
  }

  const host = value as Partial<HostDiscovery>;
  if (
    typeof host.name !== 'string' ||
    !host.name.trim() ||
    (host.mode !== 'server' && host.mode !== 'hub') ||
    (host.auth !== 'token' && host.auth !== 'oauth' && host.auth !== 'hub') ||
    typeof host.version !== 'string' ||
    !Array.isArray(host.capabilities) ||
    host.capabilities.some((item) => typeof item !== 'string')
  ) {
    throw new Error('Invalid cloud discovery response');
  }

  // A newer cloud may advertise what this version does not know; that is left out rather than kept as a string nothing checks.
  const known = new Set<string>([...HOST_CAPABILITIES, ...manifests.flatMap((manifest) => manifest.hostCapabilities ?? [])]);

  return { ...host, capabilities: host.capabilities.filter((capability): capability is HostCapability => known.has(capability)) } as HostDiscovery;
}

export async function exchangePairingCode(request: PairingRequest): Promise<string> {
  const server = remoteOrigin(request.server);
  if (!server.startsWith('https://')) {
    throw new Error('Pairing requires HTTPS');
  }

  const response = await cloudFetch(`${server}/api/pairing/exchange`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: request.code }),
    redirect: 'error',
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    throw new Error('The connection code is invalid or expired');
  }

  const value = (await response.json()) as { token?: unknown };
  if (typeof value.token !== 'string' || !value.token) {
    throw new Error('Invalid connection response');
  }

  return value.token;
}

/** OAuth hosts advertise their own public client and endpoints through discovery. */
export async function signInWithOAuth(server: string, host: HostDiscovery, open: (url: string) => Promise<void>) {
  const oauth = host.oauth;
  if (!oauth || !server.startsWith('https://') || !oauth.clientId) {
    throw new Error('This cloud has no desktop sign-in configuration.');
  }

  for (const endpoint of [oauth.authorizeUrl, oauth.tokenUrl]) {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
      throw new Error('Invalid cloud sign-in endpoint');
    }
  }

  const config = { ...oauth, encoding: 'form' as const };
  const pair = generatePkcePair();
  const state = randomUUID();
  const callback = await listenForPkceCallback({ expectedState: state });
  try {
    await open(buildPkceAuthorizeUrl(config, callback.callbackUrl, pair.challenge, state));
    const code = await callback.result;
    const token = await exchangePkceCode(config, code, pair.verifier, {
      callbackUrl: callback.callbackUrl,
      fetchFn: (input, init) => cloudFetch(String(input), { ...init, redirect: 'error' }),
      signal: AbortSignal.timeout(15000)
    });
    const response = await cloudFetch(`${server}/api/auth/session`, {
      headers: { authorization: `Bearer ${token.accessToken}` },
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok || !((await response.json()) as { authenticated: boolean }).authenticated) {
      throw new Error('Could not sign in to this cloud.');
    }

    return token.accessToken;
  } finally {
    callback.close();
  }
}

/** The token server signs the user in in the system browser. Only a short-lived code crosses the loopback callback. */
export async function signInWithBrowser(server: string, open: (url: string) => Promise<void>) {
  const state = randomUUID();
  const pair = generatePkcePair();
  const callback = await listenForPkceCallback({ expectedState: state });
  try {
    const link = new URL(server);
    link.searchParams.set('desktopCallback', callback.callbackUrl);
    link.searchParams.set('state', state);
    link.searchParams.set('challenge', pair.challenge);
    await open(link.href);
    const code = await callback.result;
    const response = await cloudFetch(`${server}/api/pairing/exchange`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, verifier: pair.verifier }),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      throw new Error('The cloud connection expired. Try again.');
    }

    const result = (await response.json()) as { token?: string };
    if (!result.token) {
      throw new Error('Invalid cloud response');
    }

    return result.token;
  } finally {
    callback.close();
  }
}
