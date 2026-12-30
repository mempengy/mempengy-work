// Local loopback TCP servers in Desktop main process that forward connections to a remote cloud container
// over per-connection binary WebSockets.
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { createWebSocketStream, WebSocket } from 'ws';
import type { TunnelInfo } from '@mempengy/shared/ipc';

export interface PortTunnelManagerParts {
  openSocket: (placeId: string, remoteThreadId: string, remotePort: number) => WebSocket;
  onChanged?: (tunnels: TunnelInfo[]) => void;
}

interface ActiveTunnel {
  key: string;
  tunnel: TunnelInfo;
  remoteThreadId: string;
  server: Server;
  tcpSockets: Set<Socket>;
  webSockets: Set<WebSocket>;
}

const tunnelKey = (placeId: string, remoteThreadId: string, remotePort: number) => `${placeId}:${remoteThreadId}:${remotePort}`;

function listenOnLoopback(server: Server, preferredPort: number): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const onError = (error: NodeJS.ErrnoException) => {
      if (preferredPort !== 0 && (error.code === 'EADDRINUSE' || error.code === 'EACCES')) {
        server.once('error', rejectPort);
        server.listen(0, '127.0.0.1');

        return;
      }

      rejectPort(error);
    };

    server.once('error', onError);
    server.once('listening', () => {
      server.off('error', onError);
      server.off('error', rejectPort);
      resolvePort((server.address() as AddressInfo).port);
    });
    server.listen(preferredPort, '127.0.0.1');
  });
}

export class PortTunnelManager {
  private readonly tunnels = new Map<string, ActiveTunnel>();

  constructor(private readonly parts: PortTunnelManagerParts) {}

  list(): TunnelInfo[] {
    return [...this.tunnels.values()].map((entry) => ({ ...entry.tunnel }));
  }

  async open(placeId: string, scopedThreadId: string, remoteThreadId: string, remotePort: number): Promise<TunnelInfo> {
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
      throw new Error(`Invalid port: ${remotePort}`);
    }

    const key = tunnelKey(placeId, remoteThreadId, remotePort);
    const existing = this.tunnels.get(key);
    if (existing) {
      return { ...existing.tunnel };
    }

    const tcpSockets = new Set<Socket>();
    const webSockets = new Set<WebSocket>();
    const server = createServer((tcpSocket) => {
      tcpSocket.pause();
      let webSocket: WebSocket;
      try {
        webSocket = this.parts.openSocket(placeId, remoteThreadId, remotePort);
      } catch {
        tcpSocket.destroy();

        return;
      }

      tcpSockets.add(tcpSocket);
      webSockets.add(webSocket);

      let isFinished = false;
      const finish = () => {
        if (isFinished) {
          return;
        }

        isFinished = true;
        tcpSockets.delete(tcpSocket);
        webSockets.delete(webSocket);
        tcpSocket.destroy();
        if (webSocket.readyState === WebSocket.OPEN || webSocket.readyState === WebSocket.CONNECTING) {
          webSocket.close();
        }
      };

      tcpSocket.once('error', finish);
      tcpSocket.once('close', finish);
      webSocket.once('error', finish);
      webSocket.once('close', finish);
      webSocket.once('unexpected-response', (_request, response) => {
        response.resume();
        finish();
      });

      webSocket.once('open', () => {
        if (isFinished) {
          finish();

          return;
        }

        const wsStream = createWebSocketStream(webSocket);
        tcpSocket.pipe(wsStream);
        wsStream.pipe(tcpSocket);
        wsStream.once('error', finish);
        wsStream.once('close', finish);
      });
    });

    const localPort = await listenOnLoopback(server, remotePort);
    const tunnel: TunnelInfo = {
      placeId,
      threadId: scopedThreadId,
      remotePort,
      localPort,
      url: `http://127.0.0.1:${localPort}`
    };

    const entry: ActiveTunnel = { key, tunnel, remoteThreadId, server, tcpSockets, webSockets };
    this.tunnels.set(key, entry);
    server.once('close', () => {
      if (this.tunnels.get(key) === entry) {
        this.tunnels.delete(key);
        this.notify();
      }
    });
    this.notify();

    return { ...tunnel };
  }

  close(placeId: string, remoteThreadId: string, remotePort: number): void {
    const entry = this.tunnels.get(tunnelKey(placeId, remoteThreadId, remotePort));
    if (entry) {
      this.teardown(entry);
    }
  }

  closeForPlace(placeId: string): void {
    for (const entry of [...this.tunnels.values()]) {
      if (entry.tunnel.placeId === placeId) {
        this.teardown(entry);
      }
    }
  }

  closeForThread(placeId: string, remoteThreadId: string): void {
    for (const entry of [...this.tunnels.values()]) {
      if (entry.tunnel.placeId === placeId && entry.remoteThreadId === remoteThreadId) {
        this.teardown(entry);
      }
    }
  }

  closeAll(): void {
    for (const entry of [...this.tunnels.values()]) {
      this.teardown(entry);
    }
  }

  private teardown(entry: ActiveTunnel): void {
    this.tunnels.delete(entry.key);
    for (const socket of entry.tcpSockets) {
      socket.destroy();
    }

    for (const webSocket of entry.webSockets) {
      webSocket.close(1001, 'Tunnel closed');
    }

    entry.tcpSockets.clear();
    entry.webSockets.clear();
    entry.server.close();
    this.notify();
  }

  private notify(): void {
    this.parts.onChanged?.(this.list());
  }
}
