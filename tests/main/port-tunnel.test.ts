import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { CONTAINER_PATHS, type ControlFrame } from '@mempengy/core/container/protocol';
import type { ContainerIdentity, ContainerLeases } from '@mempengy/core/container/control/leases';
import { isValidTunnelId, TunnelBroker, type TunnelRequest } from '@mempengy/core/container/control/tunnels';
import { TunnelDialer, type TunnelDirective } from '@mempengy/core/container/runtime/tunnels';
import { PortTunnelManager } from '@mempengy/core/remote/tunnels';

interface TestControlServer {
  url: string;
  broker: TunnelBroker;
  close(): Promise<void>;
}

/** Minimal HTTP/WS server exercising `/api/tunnels/:threadId/:port` and `/api/container/tunnel/:id`. */
async function startControlServer(parts: {
  identityForToken: (token: string) => ContainerIdentity | null;
  leases: Pick<ContainerLeases, 'current'>;
  requestContainerTunnel: (ownerId: string, request: TunnelRequest) => Promise<boolean>;
  peerUrl?: string;
  handshakeTimeoutMs?: number;
}): Promise<TestControlServer> {
  const wss = new WebSocketServer({ noServer: true });
  const holder: { broker?: TunnelBroker } = {};
  const server: Server = createHttpServer((_request, response) => {
    response.writeHead(404);
    response.end();
  });

  server.on('upgrade', (request: IncomingMessage, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const containerPrefix = `${CONTAINER_PATHS.tunnel}/`;
    if (url.pathname.startsWith(containerPrefix)) {
      const tunnelId = url.pathname.slice(containerPrefix.length);
      const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? '';
      const identity = parts.identityForToken(token);
      if (!identity || !isValidTunnelId(tunnelId)) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');

        return;
      }

      wss.handleUpgrade(request, socket, head, (webSocket) => holder.broker?.attachFromContainer(webSocket, identity, tunnelId));

      return;
    }

    const clientMatch = /^\/api\/tunnels\/([^/]+)\/(\d{1,5})$/.exec(url.pathname);
    if (clientMatch) {
      const threadId = decodeURIComponent(clientMatch[1]);
      const port = Number(clientMatch[2]);
      wss.handleUpgrade(request, socket, head, (webSocket) => {
        void holder.broker?.openFromClient(webSocket, { ownerId: 'user-1', threadId, port });
      });

      return;
    }

    socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const broker = new TunnelBroker({
    leases: parts.leases as ContainerLeases,
    requestContainerTunnel: parts.requestContainerTunnel,
    peerUrl: parts.peerUrl ?? baseUrl,
    handshakeTimeoutMs: parts.handshakeTimeoutMs
  });
  holder.broker = broker;

  return {
    url: baseUrl,
    broker,
    close: async () => {
      broker.close();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}

/** Sample app server inside a "container" supporting both HTTP and WebSocket (like Vite HMR). */
async function startAppServer(): Promise<{ port: number; close(): Promise<void> }> {
  const wss = new WebSocketServer({ noServer: true });
  wss.on('connection', (webSocket) => {
    webSocket.on('message', (message) => webSocket.send(`echo:${String(message)}`));
  });

  const server = createHttpServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ method: request.method, path: request.url, body: Buffer.concat(chunks).toString('utf8') }));
    });
  });

  server.on('upgrade', (request, socket, head) => {
    wss.handleUpgrade(request, socket, head, (webSocket) => wss.emit('connection', webSocket, request));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}

const IDENTITY_USER_1: ContainerIdentity = { ownerId: 'user-1', containerId: 'ctr-1', epoch: 1 };
const IDENTITY_USER_2: ContainerIdentity = { ownerId: 'user-2', containerId: 'ctr-2', epoch: 1 };

test('Desktop tunnel forwards HTTP and WebSocket traffic end-to-end and enforces port ownership', async () => {
  const app = await startAppServer();
  const forbiddenApp = await startAppServer();
  const dialerHolder: { dialer?: TunnelDialer } = {};

  const control = await startControlServer({
    identityForToken: (token) => (token === 'token-1' ? IDENTITY_USER_1 : null),
    leases: {
      current: async () => ({
        ownerId: 'user-1',
        containerId: 'ctr-1',
        epoch: 1,
        state: 'ready',
        serverId: 'srv-1',
        serverUrl: '',
        runningChats: []
      })
    },
    requestContainerTunnel: async (_ownerId, request) => {
      const directive: TunnelDirective = { type: 'tunnel', ...request };
      void dialerHolder.dialer?.open(directive);

      return true;
    },
    handshakeTimeoutMs: 500
  });

  const dialer = new TunnelDialer({
    session: {
      authorization: 'Bearer token-1',
      url: (path) => new URL(path, control.url)
    },
    listeningPorts: async (threadId) => new Set(threadId === 'chat-1' ? [app.port] : [])
  });
  dialerHolder.dialer = dialer;

  const manager = new PortTunnelManager({
    openSocket: (_placeId, threadId, port) => {
      const endpoint = new URL(`/api/tunnels/${encodeURIComponent(threadId)}/${port}`, control.url);
      endpoint.protocol = 'ws:';

      return new WebSocket(endpoint);
    }
  });

  try {
    // Open tunnel to owned port
    const tunnel = await manager.open('place-1', 'pengy-place:place-1:chat-1', 'chat-1', app.port);
    assert.ok(tunnel.localPort > 0);
    assert.equal(tunnel.url, `http://127.0.0.1:${tunnel.localPort}`);

    // Opening the same tunnel again is idempotent
    const sameTunnel = await manager.open('place-1', 'pengy-place:place-1:chat-1', 'chat-1', app.port);
    assert.equal(sameTunnel.localPort, tunnel.localPort);

    // HTTP POST through tunnel
    const response = await fetch(`${tunnel.url}/hello?x=1`, { method: 'POST', body: 'ping-body' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { method: 'POST', path: '/hello?x=1', body: 'ping-body' });

    // WebSocket (HMR-style) through the same loopback tunnel
    const wsReply = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${tunnel.localPort}/hmr`);
      ws.once('open', () => ws.send('reload'));
      ws.once('message', (message) => {
        ws.close();
        resolve(String(message));
      });
      ws.once('error', reject);
    });
    assert.equal(wsReply, 'echo:reload');

    // Port not owned by chat-1 is refused by TunnelDialer
    const blockedTunnel = await manager.open('place-1', 'pengy-place:place-1:chat-1', 'chat-1', forbiddenApp.port);
    await assert.rejects(fetch(`${blockedTunnel.url}/secret`));
  } finally {
    manager.closeAll();
    dialer.close();
    await control.close();
    await app.close();
    await forbiddenApp.close();
  }
});

test('multi-replica rendezvous routes container directly to the replica holding Desktop and rejects cross-user hijacking', async () => {
  const app = await startAppServer();
  const dialerHolder: { dialer?: TunnelDialer } = {};
  const identitiesByToken: Record<string, ContainerIdentity> = {
    'token-1': IDENTITY_USER_1,
    'token-2': IDENTITY_USER_2
  };
  let capturedTunnelId = '';

  // Replica A receives Desktop's WebSocket and holds the pending tunnel; Replica B holds the container.
  const replicaA = await startControlServer({
    identityForToken: (token) => identitiesByToken[token] ?? null,
    leases: {
      current: async () => ({
        ownerId: 'user-1',
        containerId: 'ctr-1',
        epoch: 1,
        state: 'ready',
        serverId: 'replica-b',
        serverUrl: '',
        runningChats: []
      })
    },
    requestContainerTunnel: async (_ownerId, request) => {
      capturedTunnelId = request.id;
      // Simulate cross-user hijack attempt before legitimate container attaches
      const hijackEndpoint = new URL(`${CONTAINER_PATHS.tunnel}/${request.id}`, request.serverUrl!);
      hijackEndpoint.protocol = 'ws:';
      const hijackCode = await new Promise<number>((resolve) => {
        const attacker = new WebSocket(hijackEndpoint, { headers: { authorization: 'Bearer token-2' } });
        attacker.once('close', (code) => resolve(code));
      });
      assert.equal(hijackCode, 1008);

      // Replica B forwards the directive containing Replica A's peerUrl to the container
      const frame: ControlFrame = { type: 'tunnel', ...request };
      void dialerHolder.dialer?.open(frame);

      return true;
    }
  });

  // Container's default control URL points elsewhere ("replica-b"), so it MUST use `frame.serverUrl` (replicaA.url).
  const dialer = new TunnelDialer({
    session: {
      authorization: 'Bearer token-1',
      url: (path) => new URL(path, 'http://127.0.0.1:1')
    },
    listeningPorts: async () => new Set([app.port])
  });
  dialerHolder.dialer = dialer;

  const manager = new PortTunnelManager({
    openSocket: (_placeId, threadId, port) => {
      const endpoint = new URL(`/api/tunnels/${encodeURIComponent(threadId)}/${port}`, replicaA.url);
      endpoint.protocol = 'ws:';

      return new WebSocket(endpoint);
    }
  });

  try {
    const tunnel = await manager.open('place-1', 'pengy-place:place-1:chat-1', 'chat-1', app.port);
    const response = await fetch(`${tunnel.url}/multi-replica`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { method: 'GET', path: '/multi-replica', body: '' });
    assert.ok(isValidTunnelId(capturedTunnelId));
  } finally {
    manager.closeAll();
    dialer.close();
    await replicaA.close();
    await app.close();
  }
});
