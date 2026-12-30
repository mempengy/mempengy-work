import { createServer, type IncomingMessage, type OutgoingHttpHeaders } from 'node:http';
import { connect } from 'node:net';
import { checkTarget, readAllowedInternalHosts, type Resolve } from '@mempengy/core/container/control/network';
import { openOutbound } from '@mempengy/core/container/control/outbound';

const DEFAULT_HTTP_PORTS = [80];
const DEFAULT_CONNECT_PORTS = [443];

/** Parses a comma-separated port list (e.g. `443,8443`). Falls back to defaults when unset. */
export function parseAllowedPorts(raw: string | undefined, defaults: readonly number[]): number[] {
  if (!raw?.trim()) {
    return [...defaults];
  }

  const ports = raw
    .split(',')
    .map((entry) => Number(entry.trim()))
    .filter((port) => Number.isInteger(port) && port >= 1 && port <= 65_535);

  return ports.length ? [...new Set(ports)] : [...defaults];
}

export interface OutgoingProxyOptions {
  /** Comma-separated allowed destination ports for HTTP and CONNECT tunnels (defaults to `80` for HTTP and `443` for CONNECT). */
  allowedPorts?: string;
}

/** A separate service with no server credentials. The optional list narrows public access.
 * HTTP and CONNECT both connect to the addresses checked by the control plane's network rules. */
export function createOutgoingProxy(hosts?: string, resolve?: Resolve, options?: OutgoingProxyOptions) {
  const allowed = readAllowedInternalHosts(hosts);
  const addresses = { allowedInternalHosts: [], resolve };
  const httpPorts = parseAllowedPorts(options?.allowedPorts, DEFAULT_HTTP_PORTS);
  const connectPorts = parseAllowedPorts(options?.allowedPorts, DEFAULT_CONNECT_PORTS);

  function targetOf(request: IncomingMessage, isTunnel: boolean): { target: URL; port: number } {
    const address = request.url ?? '';
    const target = new URL(isTunnel ? `https://${address}` : address);
    const defaultPort = isTunnel ? 443 : 80;
    const port = target.port ? Number(target.port) : defaultPort;
    const permittedPorts = isTunnel ? connectPorts : httpPorts;
    if (
      target.protocol !== (isTunnel ? 'https:' : 'http:') ||
      target.username ||
      target.password ||
      !permittedPorts.includes(port) ||
      (isTunnel && address.toLowerCase() !== `${target.hostname}:${port}`) ||
      (hosts !== undefined && !allowed.includes(target.hostname))
    ) {
      throw new Error('Refused');
    }

    return { target, port };
  }

  const server = createServer(async (request, response) => {
    try {
      const { target } = targetOf(request, false);
      const headers: OutgoingHttpHeaders = { ...request.headers, host: target.host };
      delete headers['proxy-authorization'];
      delete headers['proxy-connection'];
      const { upstream, answer } = await openOutbound({ target, method: request.method ?? 'GET', headers, addresses });
      response.on('close', () => upstream.destroy());
      request.pipe(upstream);
      const result = await answer;
      response.writeHead(result.statusCode ?? 502, result.headers);
      result.on('error', () => response.destroy());
      result.pipe(response);
    } catch {
      response.writeHead(403).end();
    }
  });
  server.on('connect', async (request, client, head) => {
    client.on('error', () => client.destroy());
    try {
      const { target, port } = targetOf(request, true);
      const lookup = await checkTarget(target, addresses);
      if (client.destroyed) {
        return;
      }

      const upstream = connect({ host: target.hostname, port, lookup });
      client.on('close', () => upstream.destroy());
      upstream.on('error', () => client.destroy());
      upstream.setTimeout(300_000, () => upstream.destroy());
      upstream.on('close', () => client.destroy());
      upstream.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        upstream.write(head);
        client.pipe(upstream).pipe(client);
      });
    } catch {
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    }
  });

  return server;
}
