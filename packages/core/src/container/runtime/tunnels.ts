// Opens outbound WebSocket tunnel legs from a user's container to the control plane, strictly limited to
// loopback ports owned by a running job of the requested chat.
import { createConnection, type Socket } from 'node:net';
import { createWebSocketStream, WebSocket } from 'ws';
import { CONTAINER_PATHS, type ControlFrame } from '../protocol';
import type { ControlSession } from './session';

const CONNECT_TIMEOUT_MS = 5000;
const HANDSHAKE_TIMEOUT_MS = 10_000;

export type TunnelDirective = Extract<ControlFrame, { type: 'tunnel' }>;

export interface TunnelDialerParts {
  session: Pick<ControlSession, 'url' | 'authorization'>;
  /** Returns the TCP ports owned by running jobs of `threadId`. */
  listeningPorts: (threadId: string) => Promise<ReadonlySet<number>>;
}

function connectOnce(host: string, port: number): Promise<Socket> {
  return new Promise((resolveSocket, rejectSocket) => {
    const socket = createConnection({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      rejectSocket(new Error(`Timed out connecting to ${host}:${port}`));
    }, CONNECT_TIMEOUT_MS);
    timer.unref();

    socket.once('connect', () => {
      clearTimeout(timer);
      resolveSocket(socket);
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      socket.destroy();
      rejectSocket(error);
    });
  });
}

async function connectLoopback(port: number): Promise<Socket> {
  try {
    return await connectOnce('127.0.0.1', port);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ECONNREFUSED') {
      throw error;
    }

    return connectOnce('::1', port);
  }
}

function tunnelEndpoint(session: Pick<ControlSession, 'url'>, id: string, serverUrl?: string): URL {
  const path = `${CONTAINER_PATHS.tunnel}/${encodeURIComponent(id)}`;
  const endpoint = serverUrl ? new URL(path, serverUrl) : session.url(path);
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';

  return endpoint;
}

export class TunnelDialer {
  private readonly activeTcp = new Set<Socket>();
  private readonly activeWs = new Set<WebSocket>();
  private isClosed = false;

  constructor(private readonly parts: TunnelDialerParts) {}

  async open({ id, threadId, port, serverUrl }: TunnelDirective): Promise<void> {
    if (this.isClosed || !Number.isInteger(port) || port < 1 || port > 65535) {
      return;
    }

    const ports = await this.parts.listeningPorts(threadId);
    if (this.isClosed || !ports.has(port)) {
      return;
    }

    let tcpSocket: Socket;
    try {
      tcpSocket = await connectLoopback(port);
    } catch {
      return;
    }

    tcpSocket.pause();

    if (this.isClosed) {
      tcpSocket.destroy();

      return;
    }

    const endpoint = tunnelEndpoint(this.parts.session, id, serverUrl);
    const webSocket = new WebSocket(endpoint, {
      headers: { authorization: this.parts.session.authorization },
      handshakeTimeout: HANDSHAKE_TIMEOUT_MS
    });

    this.activeTcp.add(tcpSocket);
    this.activeWs.add(webSocket);

    let isFinished = false;
    const finish = () => {
      if (isFinished) {
        return;
      }

      isFinished = true;
      this.activeTcp.delete(tcpSocket);
      this.activeWs.delete(webSocket);
      tcpSocket.destroy();
      if (webSocket.readyState === WebSocket.OPEN || webSocket.readyState === WebSocket.CONNECTING) {
        webSocket.close();
      }
    };

    tcpSocket.once('error', finish);
    tcpSocket.once('close', finish);
    webSocket.once('error', finish);
    webSocket.once('close', finish);

    webSocket.once('open', () => {
      if (isFinished || this.isClosed) {
        finish();

        return;
      }

      const wsStream = createWebSocketStream(webSocket);
      tcpSocket.pipe(wsStream);
      wsStream.pipe(tcpSocket);
      wsStream.once('error', finish);
      wsStream.once('close', finish);
    });
  }

  close(): void {
    this.isClosed = true;
    for (const socket of this.activeTcp) {
      socket.destroy();
    }

    for (const socket of this.activeWs) {
      socket.close(1001, 'Container stopping');
    }

    this.activeTcp.clear();
    this.activeWs.clear();
  }
}
