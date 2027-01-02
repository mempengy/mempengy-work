// Git, `gh` and programs in the container. Git is pointed at the control plane's git address for every host it serves, through the
// environment, so no repository and no file holds the credential. `gh` sends its requests to a local socket, and a relay passes them on.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { COMMAND_ENVIRONMENT, GIT_ADDRESS } from '../../sandbox';
import { CONTAINER_PATHS, gatewayUrl } from '../protocol';
import { createGatewayFetch } from './gateway';
import type { ControlSession } from './session';

const isHostName = (host: string) => /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?$/i.test(host);

/** The git settings, in the variables git reads them from. */
export function gitEnvironment(session: ControlSession, hosts: string[]): Record<string, string> {
  const base = session.url(`${CONTAINER_PATHS.git}/`).href;
  const entries: [string, string][] = hosts
    .filter(isHostName)
    .flatMap((host) => [`https://${host}/`, `git@${host}:`, `ssh://git@${host}/`].map((from): [string, string] => [`url.${base}${host}/.insteadOf`, from]));
  // For addresses under the control plane's git address only, so the credential is never sent anywhere else.
  entries.push([`http.${base}.extraHeader`, `Authorization: ${session.authorization}`], [`http.${base}.proxy`, ''], [`credential.${base}.helper`, '']);

  return {
    [GIT_ADDRESS]: base,
    GIT_CONFIG_COUNT: String(entries.length),
    ...Object.fromEntries(
      entries.flatMap(([key, value], i) => [
        [`GIT_CONFIG_KEY_${i}`, key],
        [`GIT_CONFIG_VALUE_${i}`, value]
      ])
    )
  };
}

/** The operator's outgoing proxy, in the variables programs and Node's own `fetch` read. The control plane is reached directly. */
export function proxyEnvironment(proxy: string | undefined, serverUrl: string): Record<string, string> {
  if (!proxy) {
    return {};
  }

  const direct = ['localhost', '127.0.0.1', new URL(serverUrl).hostname].join(',');

  return {
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    http_proxy: proxy,
    https_proxy: proxy,
    NO_PROXY: direct,
    no_proxy: direct,
    NODE_USE_ENV_PROXY: '1'
  };
}

/** `gh`'s settings: its socket, and a token that opens nothing, without which it would ask the person to sign in. */
export function ghEnvironment(folder: string, socket: string, hosts: string[]): Record<string, string> {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'config.yml'), `version: 1\nhttp_unix_socket: ${JSON.stringify(socket)}\n`);
  if (hosts.length === 0) {
    return { GH_CONFIG_DIR: folder, GH_TOKEN: 'pengy-gateway' };
  }

  return { GH_CONFIG_DIR: folder, GH_TOKEN: 'pengy-gateway', GH_ENTERPRISE_TOKEN: 'pengy-gateway' };
}

/** An API subdomain (`api.<host>`, `uploads.<host>`) belongs to `<host>`; any other host is its own. */
function accountHostOf(host: string, hosts: string[]): string | undefined {
  return hosts.find((served) => host === served || host === `api.${served}` || host === `uploads.${served}`);
}

const DROPPED = ['host', 'connection', 'content-length', 'transfer-encoding', 'content-encoding', 'keep-alive'];

/** Passes what `gh` sends to its socket on to the gateway, which adds the account's token. */
export function startGhRelay(session: ControlSession, socket: string, hosts: () => string[]): Server {
  const server = createServer((request, response) => {
    const relay = async () => {
      const host = request.headers.host ?? '';
      const account = accountHostOf(host, hosts());
      if (!account) {
        response.writeHead(403).end('This host is not served.');

        return;
      }

      const controller = new AbortController();
      response.on('close', () => controller.abort());
      const headers = Object.entries(request.headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !DROPPED.includes(entry[0]));
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        chunks.push(chunk as Buffer);
      }

      const send = createGatewayFetch(session, 'git-account', account);
      const answer = await send(gatewayUrl(session.serverUrl, 'git-account', account, `https://${host}${request.url}`), {
        method: request.method,
        headers,
        body: chunks.length ? Buffer.concat(chunks) : undefined,
        signal: controller.signal
      });
      response.writeHead(answer.status, Object.fromEntries([...answer.headers].filter(([name]) => !DROPPED.includes(name))));
      if (answer.body) {
        await pipeline(Readable.fromWeb(answer.body as Parameters<typeof Readable.fromWeb>[0]), response);
      } else {
        response.end();
      }
    };

    void relay().catch(() => (response.headersSent ? response.destroy() : response.writeHead(502).end('The control plane cannot be reached.')));
  });
  rmSync(socket, { force: true });
  server.listen(socket);

  return server;
}

/**
 * Sets the environment every command and every git call of this process runs with. It is set on the process, which holds these and
 * nothing secret beyond the container's own credential.
 */
export function setCommandEnvironment(environment: Record<string, string>): void {
  Object.assign(process.env, environment);
  process.env[COMMAND_ENVIRONMENT] = Object.keys(environment).join(',');
}
