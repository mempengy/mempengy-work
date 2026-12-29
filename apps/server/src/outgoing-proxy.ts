import { createServer, type IncomingMessage, type OutgoingHttpHeaders } from 'node:http';
import { connect } from 'node:net';
import { checkTarget, readAllowedInternalHosts, type Resolve } from '@mempengy/core/container/control/network';
import { openOutbound } from '@mempengy/core/container/control/outbound';

/** A separate service with no server credentials. The optional list narrows public access.
 * HTTP and CONNECT both connect to the addresses checked by the control plane's network rules. */
export function createOutgoingProxy(hosts?: string, resolve?: Resolve) {
  const allowed = readAllowedInternalHosts(hosts);
  const addresses = { allowedInternalHosts: [], resolve };

  function targetOf(request: IncomingMessage, isTunnel: boolean) {
    const address = request.url ?? '';
    const target = new URL(isTunnel ? `https://${address}` : address);
    if (
      target.protocol !== (isTunnel ? 'https:' : 'http:') ||
      target.username ||
      target.password ||
      target.port ||
      (isTunnel && address.toLowerCase() !== `${target.hostname}:443`) ||
      (hosts !== undefined && !allowed.includes(target.hostname))
    ) {
      throw new Error('Refused');
    }

    return target;
  }

  const server = createServer(async (request, response) => {
    try {
      const target = targetOf(request, false);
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
      const target = targetOf(request, true);
      const lookup = await checkTarget(target, addresses);
      if (client.destroyed) {
        return;
      }

      const upstream = connect({ host: target.hostname, port: 443, lookup });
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
