import type { HostDiscovery } from '../../shared/transport';
import { remoteOrigin } from './hosts';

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
  const response = await fetch(`${remoteOrigin(server)}/.well-known/mempengy`, { redirect: 'error', signal: AbortSignal.timeout(10000) });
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
    (host.auth !== 'token' && host.auth !== 'oauth') ||
    typeof host.version !== 'string' ||
    !Array.isArray(host.capabilities) ||
    host.capabilities.some((item) => typeof item !== 'string')
  ) {
    throw new Error('Invalid cloud discovery response');
  }

  return host as HostDiscovery;
}

export async function exchangePairingCode(request: PairingRequest): Promise<string> {
  const server = remoteOrigin(request.server);
  if (!server.startsWith('https://')) {
    throw new Error('Pairing requires HTTPS');
  }

  const response = await fetch(`${server}/api/pairing/exchange`, {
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
