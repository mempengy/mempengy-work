// Bridges a Desktop client's tunnel WebSocket with the user's container's outbound tunnel WebSocket.
// Each TCP connection gets one binary WebSocket pair with native stream backpressure and no custom framing.
import { randomBytes } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { createWebSocketStream, WebSocket } from 'ws';
import type { ContainerIdentity, ContainerLeases } from './leases';

const HANDSHAKE_TIMEOUT_MS = 10_000;
const MAX_TUNNELS_PER_USER = 64;
const TUNNEL_ID_BYTES = 24;
const TUNNEL_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export interface TunnelRequest {
  id: string;
  threadId: string;
  port: number;
  serverUrl?: string;
}

export interface ClientTunnelOpen {
  ownerId: string;
  threadId: string;
  port: number;
}

export interface TunnelBrokerParts {
  leases: ContainerLeases;
  /** Sends a tunnel-open frame to the user's live container (locally or via peer rendezvous). */
  requestContainerTunnel: (ownerId: string, request: TunnelRequest) => Promise<boolean>;
  /** This replica's own reachable address for containers when another replica holds the user's container. */
  peerUrl?: string;
  handshakeTimeoutMs?: number;
  maxPerUser?: number;
}

interface PendingTunnel {
  ownerId: string;
  containerId: string;
  epoch: number;
  clientSocket: WebSocket;
  clientStream: Duplex;
  timer: ReturnType<typeof setTimeout>;
  releaseCount: () => void;
}

export function isValidTunnelId(value: string): boolean {
  return TUNNEL_ID_PATTERN.test(value);
}

/** Pipes two open binary WebSockets bidirectionally and tears both down when either ends. */
function bridgeWebSockets(clientSocket: WebSocket, clientStream: Duplex, containerSocket: WebSocket, onClose: () => void): void {
  const containerStream = createWebSocketStream(containerSocket);
  let isFinished = false;

  const finish = () => {
    if (isFinished) {
      return;
    }

    isFinished = true;
    clientStream.destroy();
    containerStream.destroy();
    if (clientSocket.readyState === WebSocket.OPEN || clientSocket.readyState === WebSocket.CONNECTING) {
      clientSocket.close();
    }

    if (containerSocket.readyState === WebSocket.OPEN || containerSocket.readyState === WebSocket.CONNECTING) {
      containerSocket.close();
    }

    onClose();
  };

  clientStream.pipe(containerStream);
  containerStream.pipe(clientStream);

  clientStream.once('error', finish);
  containerStream.once('error', finish);
  clientStream.once('close', finish);
  containerStream.once('close', finish);
  clientSocket.once('close', finish);
  containerSocket.once('close', finish);
}

export class TunnelBroker {
  private readonly pending = new Map<string, PendingTunnel>();
  private readonly activeCount = new Map<string, number>();
  private readonly activeSockets = new Set<WebSocket>();
  private isClosed = false;

  constructor(private readonly parts: TunnelBrokerParts) {}

  /** Accepts an authenticated Desktop WebSocket and asks the user's live container to dial back. */
  async openFromClient(clientSocket: WebSocket, { ownerId, threadId, port }: ClientTunnelOpen): Promise<void> {
    const refusal = this.validateClientOpen(ownerId, threadId, port);
    if (refusal) {
      clientSocket.close(refusal.code, refusal.reason);

      return;
    }

    const lease = await this.parts.leases.current(ownerId);
    if (!lease || lease.state !== 'ready') {
      clientSocket.close(1013, 'No live session for this cloud');

      return;
    }

    if (clientSocket.readyState !== WebSocket.OPEN) {
      return;
    }

    const tunnelId = this.registerPending(clientSocket, { ownerId, containerId: lease.containerId, epoch: lease.epoch });
    try {
      const wasDispatched = await this.parts.requestContainerTunnel(ownerId, {
        id: tunnelId,
        threadId,
        port,
        ...(this.parts.peerUrl ? { serverUrl: this.parts.peerUrl } : {})
      });
      if (!wasDispatched) {
        this.failPending(tunnelId, 1013, 'Session is unavailable for tunneling');
      }
    } catch {
      this.failPending(tunnelId, 1011, 'Could not reach session');
    }
  }

  private validateClientOpen(ownerId: string, threadId: string, port: number): { code: number; reason: string } | null {
    if (this.isClosed) {
      return { code: 1001, reason: 'Server is shutting down' };
    }

    if (!threadId || !Number.isInteger(port) || port < 1 || port > 65535) {
      return { code: 1008, reason: 'Invalid tunnel target' };
    }

    const maxPerUser = this.parts.maxPerUser ?? MAX_TUNNELS_PER_USER;
    if ((this.activeCount.get(ownerId) ?? 0) >= maxPerUser) {
      return { code: 1013, reason: 'Too many open tunnels' };
    }

    return null;
  }

  private registerPending(clientSocket: WebSocket, identity: ContainerIdentity): string {
    const tunnelId = randomBytes(TUNNEL_ID_BYTES).toString('base64url');
    const releaseCount = this.acquireCount(identity.ownerId);
    // Attach the stream immediately in paused mode so early frames from Desktop are buffered until the container joins.
    const clientStream = createWebSocketStream(clientSocket);
    clientStream.pause();
    const timeoutMs = this.parts.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS;
    const timer = setTimeout(() => {
      const entry = this.pending.get(tunnelId);
      if (!entry) {
        return;
      }

      this.pending.delete(tunnelId);
      entry.clientStream.destroy();
      entry.releaseCount();
      if (entry.clientSocket.readyState === WebSocket.OPEN) {
        entry.clientSocket.close(1011, 'Tunnel timed out');
      }
    }, timeoutMs);
    timer.unref();

    this.pending.set(tunnelId, { ...identity, clientSocket, clientStream, timer, releaseCount });
    clientSocket.once('close', () => {
      const entry = this.pending.get(tunnelId);
      if (!entry) {
        return;
      }

      this.pending.delete(tunnelId);
      clearTimeout(entry.timer);
      entry.clientStream.destroy();
      entry.releaseCount();
    });

    return tunnelId;
  }

  /** Pairs an outbound WebSocket from a user's container with the waiting Desktop WebSocket. */
  attachFromContainer(containerSocket: WebSocket, identity: ContainerIdentity, tunnelId: string): void {
    const entry = this.pending.get(tunnelId);
    if (!entry || entry.ownerId !== identity.ownerId || entry.containerId !== identity.containerId || entry.epoch !== identity.epoch) {
      containerSocket.close(1008, 'Unknown or unauthorized tunnel');

      return;
    }

    this.pending.delete(tunnelId);
    clearTimeout(entry.timer);

    if (entry.clientSocket.readyState !== WebSocket.OPEN || containerSocket.readyState !== WebSocket.OPEN) {
      entry.clientStream.destroy();
      entry.releaseCount();
      containerSocket.close();
      entry.clientSocket.close();

      return;
    }

    this.activeSockets.add(entry.clientSocket);
    this.activeSockets.add(containerSocket);
    bridgeWebSockets(entry.clientSocket, entry.clientStream, containerSocket, () => {
      this.activeSockets.delete(entry.clientSocket);
      this.activeSockets.delete(containerSocket);
      entry.releaseCount();
    });
  }

  close(): void {
    this.isClosed = true;
    for (const [tunnelId, entry] of this.pending) {
      this.pending.delete(tunnelId);
      clearTimeout(entry.timer);
      entry.clientStream.destroy();
      entry.releaseCount();
      entry.clientSocket.close(1001, 'Server is shutting down');
    }

    for (const socket of this.activeSockets) {
      socket.close(1001, 'Server is shutting down');
    }

    this.activeSockets.clear();
  }

  private acquireCount(ownerId: string): () => void {
    this.activeCount.set(ownerId, (this.activeCount.get(ownerId) ?? 0) + 1);
    let isReleased = false;

    return () => {
      if (isReleased) {
        return;
      }

      isReleased = true;
      const next = (this.activeCount.get(ownerId) ?? 1) - 1;
      if (next <= 0) {
        this.activeCount.delete(ownerId);
      } else {
        this.activeCount.set(ownerId, next);
      }
    };
  }

  private failPending(tunnelId: string, code: number, reason: string): void {
    const entry = this.pending.get(tunnelId);
    if (!entry) {
      return;
    }

    this.pending.delete(tunnelId);
    clearTimeout(entry.timer);
    entry.clientStream.destroy();
    entry.releaseCount();
    if (entry.clientSocket.readyState === WebSocket.OPEN) {
      entry.clientSocket.close(code, reason);
    }
  }
}
