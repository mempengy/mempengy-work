// What containers ask of the control plane over HTTP and WebSocket (`CONTAINER_PATHS`). Everything after joining is looked up by the
// credential, so nothing a request says about who it is counts.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { runAsOwner } from '../../ownership';
import { CONTAINER_PATHS, joinRequest } from '../protocol';
import type { UserArchives } from './archives';
import type { ContainerHub } from './hub';
import type { ContainerIdentity, ContainerLeases } from './leases';
import { ContainerRefusal } from './refusal';
import type { SavedWorkStore } from './saved-work';
import { isValidTunnelId, type TunnelBroker } from './tunnels';

const MAX_JOIN_BYTES = 10_000;
/** The largest request of a data operation: a skill's archive in base64, with room to spare. */
const MAX_OPERATION_BYTES = 40 * 1024 * 1024;
const MAX_PART_BYTES = 100 * 1024 * 1024;
const MAX_FRAME_BYTES = 40 * 1024 * 1024;

type Route = (incoming: IncomingMessage, response: ServerResponse, identity: ContainerIdentity) => Promise<void>;

export interface ContainerRoutesParts {
  leases: ContainerLeases;
  operations: (request: string, identity: ContainerIdentity) => Promise<string>;
  gateway: Route;
  git: Route;
  archives: UserArchives;
  savedWork: SavedWorkStore;
  hub: ContainerHub;
  tunnels?: TunnelBroker;
}

async function readBody(incoming: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of incoming) {
    size += (chunk as Buffer).length;
    if (size > limit) {
      throw new ContainerRefusal('over_limit', 'The request is too large.');
    }

    chunks.push(chunk as Buffer);
  }

  return Buffer.concat(chunks);
}

function answer(response: ServerResponse, status: number, body: string | Uint8Array, type = 'application/json'): void {
  response.writeHead(status, { 'content-type': type });
  response.end(body);
}

const credentialOf = (incoming: IncomingMessage): string => /^Bearer ([A-Za-z0-9_-]{1,200})$/.exec(incoming.headers.authorization ?? '')?.[1] ?? '';

const isUnder = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

export class ContainerRoutes {
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  constructor(private readonly parts: ContainerRoutesParts) {}

  /** Takes the request if it is a container's. */
  handle(incoming: IncomingMessage, response: ServerResponse): boolean {
    // The path as sent: a URL parser would resolve dot segments, and the routes check them themselves.
    const path = (incoming.url ?? '').split('?')[0];
    if (!path.startsWith('/api/container/')) {
      return false;
    }

    void this.route(incoming, response, path).catch((error: unknown) => refuse(response, error));

    return true;
  }

  /** Takes the upgrade if it is a container's event or tunnel connection. */
  upgrade(incoming: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const path = (incoming.url ?? '').split('?')[0];
    const isEvents = path === CONTAINER_PATHS.events;
    const tunnelPrefix = `${CONTAINER_PATHS.tunnel}/`;
    const isTunnel = path.startsWith(tunnelPrefix);
    if (!isEvents && !isTunnel) {
      return false;
    }

    const tunnelId = isTunnel ? path.slice(tunnelPrefix.length) : '';
    if (isTunnel && (!this.parts.tunnels || !isValidTunnelId(tunnelId))) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');

      return true;
    }

    socket.on('error', () => socket.destroy());
    void this.parts.leases.identify(credentialOf(incoming)).then(
      (identity) =>
        this.sockets.handleUpgrade(incoming, socket, head, (webSocket) => {
          if (isEvents) {
            this.parts.hub.attach(webSocket, identity);
          } else {
            this.parts.tunnels?.attachFromContainer(webSocket, identity, tunnelId);
          }
        }),
      (error: unknown) => {
        const status = error instanceof ContainerRefusal ? error.status : 500;
        socket.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\n\r\n`);
      }
    );

    return true;
  }

  private async route(incoming: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    if (path === CONTAINER_PATHS.join && incoming.method === 'POST') {
      return this.join(incoming, response);
    }

    const identity = await this.parts.leases.identify(credentialOf(incoming));
    if (path === CONTAINER_PATHS.operations && incoming.method === 'POST') {
      const bytes = await readBody(incoming, MAX_OPERATION_BYTES);

      return answer(response, 200, await this.parts.operations(bytes.toString('utf8'), identity));
    }

    if (isUnder(path, CONTAINER_PATHS.archives) && incoming.method === 'GET') {
      return this.serveArchive(path, response, identity.ownerId);
    }

    return runAsOwner(identity.ownerId, async () => {
      if (isUnder(path, CONTAINER_PATHS.gateway)) {
        return this.parts.gateway(incoming, response, identity);
      }

      if (isUnder(path, CONTAINER_PATHS.git)) {
        return this.parts.git(incoming, response, identity);
      }

      if (isUnder(path, CONTAINER_PATHS.savedWork)) {
        return this.serveSavedWork(incoming, response, identity);
      }

      answer(response, 404, '{}');
    });
  }

  private async join(incoming: IncomingMessage, response: ServerResponse): Promise<void> {
    let body: unknown;
    try {
      const bytes = await readBody(incoming, MAX_JOIN_BYTES);
      body = JSON.parse(bytes.toString('utf8'));
    } catch {
      body = undefined;
    }

    const request = joinRequest.safeParse(body);
    if (!request.success) {
      throw new ContainerRefusal('bad_token', 'This is not a request to join.');
    }

    answer(response, 200, JSON.stringify(await this.parts.leases.join(request.data)));
  }

  private async serveArchive(path: string, response: ServerResponse, ownerId: string): Promise<void> {
    const hash = path.slice(CONTAINER_PATHS.archives.length + 1);
    const bytes = /^[0-9a-f]{64}$/.test(hash) ? await this.parts.archives.read(ownerId, hash) : null;

    return bytes ? answer(response, 200, bytes, 'application/octet-stream') : answer(response, 404, '{}');
  }

  private async serveSavedWork(incoming: IncomingMessage, response: ServerResponse, { ownerId }: ContainerIdentity): Promise<void> {
    const { savedWork } = this.parts;
    const match = /^\/([A-Za-z0-9._-]{1,191})\/([A-Za-z0-9._-]{1,191})$/.exec(
      new URL(incoming.url!, 'http://server').pathname.slice(CONTAINER_PATHS.savedWork.length)
    );
    if (!match) {
      return answer(response, 404, '{}');
    }

    const [, projectId, part] = match;
    if (incoming.method === 'PUT') {
      await savedWork.putPart(ownerId, projectId, part, await readBody(incoming, MAX_PART_BYTES));

      return answer(response, 200, '{}');
    }

    if (incoming.method === 'DELETE') {
      await savedWork.removePart(ownerId, projectId, part);

      return answer(response, 200, '{}');
    }

    const bytes = incoming.method === 'GET' ? await savedWork.readPart(ownerId, projectId, part) : null;

    return bytes ? answer(response, 200, bytes, 'application/octet-stream') : answer(response, 404, '{}');
  }
}

function refuse(response: ServerResponse, error: unknown): void {
  const isRefusal = error instanceof ContainerRefusal;
  if (!isRefusal) {
    console.warn('[containers] A request failed:', error);
  }

  if (response.headersSent) {
    response.destroy();

    return;
  }

  // A failure's own words may name what is not the container's to know.
  const body = isRefusal ? { code: error.code, message: error.message } : { code: 'unavailable', message: 'The server could not do that.' };
  answer(response, isRefusal ? error.status : 500, JSON.stringify(body));
}
