// Bridges reverse RPC calls from a user's container to their connected Desktop client(s) over `/api/client-bridge`.
// Enforces per-user socket, in-flight call, frame-size, and timeout bounds; supports multi-device clientId routing and Cluster peer relay.
import type { Cluster } from '../../cluster';
import { decodeMessage, decodeValue, encodeMessage, encodeValue } from '../../data/wire';
import { bridgeClientFrame, CLIENT_BRIDGE_LIMITS, type BridgeClientFrame, type BridgeServerFrame, type ClientBridgeSnapshot } from '../protocol';
import type { ContainerSocket } from './hub-parts';

const PEER_CALL = 'clientBridge:call';
const PEER_CANCEL = 'clientBridge:cancel';
const CLUSTER_PRESENCE = 'clientBridge:presence';
const CLUSTER_SYNC_REQUEST = 'clientBridge:syncRequest';

export interface ClientBridgeCallRequest {
  id: string;
  feature: string;
  method: string;
  threadId: string;
  args: unknown[];
}

export type ClientBridgeAnswer = { isOk: true; value?: unknown } | { isOk: false; error: { name: string; message: string; details?: Record<string, unknown> } };

export interface ClientBridgeBrokerParts {
  cluster?: Cluster;
  onCapabilitiesChanged?: (ownerId: string, snapshot: ClientBridgeSnapshot) => void;
  maxSocketsPerUser?: number;
  maxInFlightPerUser?: number;
  maxFrameBytes?: number;
  callTimeoutMs?: number;
  now?: () => number;
}

interface PendingBridgeCall {
  resolve: (answer: ClientBridgeAnswer) => void;
  timer: ReturnType<typeof setTimeout>;
  clientId: string;
}

interface LocalClient {
  ownerId: string;
  clientId: string;
  socket: ContainerSocket;
  capabilities: string[];
  threadCapabilities: Record<string, string[]>;
  lastActiveAt: number;
}

interface PeerClientRecord {
  serverId: string;
  clientId: string;
  capabilities: string[];
  threadCapabilities: Record<string, string[]>;
  lastActiveAt: number;
}

function emptySnapshot(): ClientBridgeSnapshot {
  return { capabilities: [], threadCapabilities: {} };
}

function mergeSnapshots(entries: readonly { capabilities: string[]; threadCapabilities: Record<string, string[]> }[]): ClientBridgeSnapshot {
  const capabilities = new Set<string>();
  const threadCapabilities: Record<string, Set<string>> = {};

  for (const entry of entries) {
    for (const capability of entry.capabilities) {
      capabilities.add(capability);
    }

    for (const [threadId, threadCaps] of Object.entries(entry.threadCapabilities)) {
      let current = threadCapabilities[threadId];
      if (!current) {
        current = new Set<string>();
        threadCapabilities[threadId] = current;
      }

      for (const capability of threadCaps) {
        current.add(capability);
      }
    }
  }

  return {
    capabilities: [...capabilities].sort(),
    threadCapabilities: Object.fromEntries(
      Object.entries(threadCapabilities)
        .map(([threadId, caps]) => [threadId, [...caps].sort()] as const)
        .filter(([, caps]) => caps.length > 0)
    )
  };
}

export class ClientBridgeBroker {
  private readonly localClients = new Map<string, Map<string, LocalClient>>();
  private readonly peerClients = new Map<string, Map<string, PeerClientRecord>>();
  private readonly pendingByOwner = new Map<string, Map<string, PendingBridgeCall>>();
  private readonly threadSender = new Map<string, Map<string, string>>();
  private readonly now: () => number;
  private isClosed = false;

  constructor(private readonly parts: ClientBridgeBrokerParts = {}) {
    this.now = parts.now ?? Date.now;
    const { cluster } = parts;
    if (cluster) {
      cluster.serve(
        async (method, args, ownerId) => {
          if (method === PEER_CANCEL) {
            const callId = String(args[0] ?? '');
            this.cancelLocal(ownerId, callId);

            return null;
          }

          if (method === PEER_CALL) {
            const [clientId, request] = args as [string, ClientBridgeCallRequest];
            const decoded: ClientBridgeCallRequest = {
              ...request,
              args: request.args.map(decodeValue)
            };
            const answer = await this.callLocalClient(ownerId, clientId, decoded);

            return encodeMessage(answer);
          }

          return null;
        },
        (method) => method === PEER_CALL || method === PEER_CANCEL
      );

      cluster.onNotice(CLUSTER_PRESENCE, (body) => {
        const notice = body as { serverId: string; ownerId: string; clients: Omit<PeerClientRecord, 'serverId'>[] };
        if (notice.serverId === cluster.nodeId) {
          return;
        }

        this.updatePeerPresence(notice.serverId, notice.ownerId, notice.clients);
      });

      cluster.onNotice(CLUSTER_SYNC_REQUEST, (body) => {
        const request = body as { requesterId?: string };
        if (request.requesterId === cluster.nodeId) {
          return;
        }

        this.broadcastAllPresence();
      });

      // Ask already-running peers for their active Desktop bridges so a newly started replica converges immediately.
      cluster.publishNotice(CLUSTER_SYNC_REQUEST, { requesterId: cluster.nodeId });
    }
  }

  /** Remembers which Desktop client submitted or resumed a chat turn so reverse calls prefer that device. */
  noteWindowSender(ownerId: string, threadId: string, senderId: string): void {
    if (!ownerId || !threadId || !senderId) {
      return;
    }

    let threads = this.threadSender.get(ownerId);
    if (!threads) {
      threads = new Map();
      this.threadSender.set(ownerId, threads);
    }

    threads.set(threadId, senderId);

    const local = this.localClients.get(ownerId)?.get(senderId);
    if (local) {
      local.lastActiveAt = this.now();
    }
  }

  /** Current union of capabilities offered by all connected Desktop bridges for this user. */
  snapshot(ownerId: string): ClientBridgeSnapshot {
    const locals = [...(this.localClients.get(ownerId)?.values() ?? [])];
    const peers = [...(this.peerClients.get(ownerId)?.values() ?? [])];
    if (!locals.length && !peers.length) {
      return emptySnapshot();
    }

    return mergeSnapshots([...locals, ...peers]);
  }

  /** Attaches an authenticated Desktop bridge WebSocket for `(ownerId, clientId)`. */
  attach(socket: ContainerSocket, { ownerId, clientId }: { ownerId: string; clientId: string }): void {
    if (this.isClosed) {
      socket.close();

      return;
    }

    let ownerClients = this.localClients.get(ownerId);
    if (!ownerClients) {
      ownerClients = new Map();
      this.localClients.set(ownerId, ownerClients);
    }

    const maxSockets = this.parts.maxSocketsPerUser ?? CLIENT_BRIDGE_LIMITS.maxSocketsPerUser;
    const existing = ownerClients.get(clientId);
    if (!existing && ownerClients.size >= maxSockets) {
      socket.close();

      return;
    }

    if (existing) {
      existing.socket.close();
      this.failPendingForClient(ownerId, clientId, 'Desktop client reconnected before answering.');
    }

    const client: LocalClient = {
      ownerId,
      clientId,
      socket,
      capabilities: [],
      threadCapabilities: {},
      lastActiveAt: this.now()
    };
    ownerClients.set(clientId, client);

    const maxFrameBytes = this.parts.maxFrameBytes ?? CLIENT_BRIDGE_LIMITS.maxFrameBytes;
    socket.on('message', (raw) => {
      const byteLength = typeof raw === 'string' ? Buffer.byteLength(raw) : raw.byteLength;
      if (byteLength > maxFrameBytes) {
        socket.close();

        return;
      }

      let frame: BridgeClientFrame;
      try {
        frame = bridgeClientFrame.parse(JSON.parse(String(raw)));
      } catch {
        socket.close();

        return;
      }

      if (ownerClients?.get(clientId) !== client) {
        return;
      }

      client.lastActiveAt = this.now();
      if (frame.type === 'register') {
        client.capabilities = [...new Set(frame.capabilities)];
        client.threadCapabilities = Object.fromEntries(
          Object.entries(frame.threadCapabilities ?? {}).map(([threadId, caps]) => [threadId, [...new Set(caps)]])
        );
        this.broadcastPresence(ownerId);
        this.parts.onCapabilitiesChanged?.(ownerId, this.snapshot(ownerId));

        return;
      }

      this.receiveAnswer(ownerId, frame);
    });

    socket.on('error', (error) => console.warn('[client-bridge] Desktop socket failed:', error.message));
    socket.on('close', () => {
      if (ownerClients?.get(clientId) !== client) {
        return;
      }

      ownerClients.delete(clientId);
      if (!ownerClients.size) {
        this.localClients.delete(ownerId);
      }

      this.failPendingForClient(ownerId, clientId, 'Your Desktop app disconnected before completing the action.');
      this.broadcastPresence(ownerId);
      this.parts.onCapabilitiesChanged?.(ownerId, this.snapshot(ownerId));
    });
  }

  /** Routes a container's `clientCall` to the preferred Desktop client (locally or via a peer replica). */
  async call(ownerId: string, request: ClientBridgeCallRequest): Promise<ClientBridgeAnswer> {
    if (this.isClosed) {
      return { isOk: false, error: { name: 'Error', message: 'The server is shutting down.' } };
    }

    const target = this.pickTarget(ownerId, request.threadId);
    if (!target) {
      return {
        isOk: false,
        error: { name: 'Error', message: 'No Desktop app is connected to handle this action.' }
      };
    }

    if (target.kind === 'local') {
      return this.callLocalClient(ownerId, target.clientId, request);
    }

    const { cluster } = this.parts;
    if (!cluster) {
      return { isOk: false, error: { name: 'Error', message: 'No Desktop app is connected to handle this action.' } };
    }

    try {
      const encoded: ClientBridgeCallRequest = { ...request, args: request.args.map(encodeValue) };
      const timeoutMs = (this.parts.callTimeoutMs ?? CLIENT_BRIDGE_LIMITS.callTimeoutMs) + 5000;
      const raw = (await cluster.call(target.serverId, PEER_CALL, [target.clientId, encoded], { ownerId, timeoutMs })) as string;

      return decodeMessage(raw) as ClientBridgeAnswer;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      return { isOk: false, error: { name: 'Error', message } };
    }
  }

  /** Cancels an in-flight call on whichever replica holds the target Desktop client. */
  cancel(ownerId: string, callId: string): void {
    if (this.cancelLocal(ownerId, callId)) {
      return;
    }

    const { cluster } = this.parts;
    if (!cluster) {
      return;
    }

    const peers = this.peerClients.get(ownerId);
    if (!peers) {
      return;
    }

    const serverIds = new Set([...peers.values()].map((peer) => peer.serverId));
    for (const serverId of serverIds) {
      void cluster.call(serverId, PEER_CANCEL, [callId], ownerId).catch(() => undefined);
    }
  }

  close(): void {
    this.isClosed = true;
    for (const ownerId of [...this.localClients.keys()]) {
      this.parts.cluster?.publishNotice(CLUSTER_PRESENCE, { serverId: this.parts.cluster.nodeId, ownerId, clients: [] });
    }

    for (const [ownerId, pending] of this.pendingByOwner) {
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.resolve({ isOk: false, error: { name: 'Error', message: 'The server is shutting down.' } });
      }

      pending.clear();
      this.pendingByOwner.delete(ownerId);
    }

    for (const clients of this.localClients.values()) {
      for (const client of clients.values()) {
        client.socket.close();
      }
    }

    this.localClients.clear();
    this.peerClients.clear();
    this.threadSender.clear();
  }

  private pickTarget(ownerId: string, threadId: string): { kind: 'local'; clientId: string } | { kind: 'peer'; serverId: string; clientId: string } | null {
    const preferredClientId = this.threadSender.get(ownerId)?.get(threadId);
    const locals = this.localClients.get(ownerId);
    const peers = this.peerClients.get(ownerId);
    if (preferredClientId) {
      const preferred = this.findClient(locals, peers, preferredClientId);
      if (preferred) {
        return preferred;
      }
    }

    return this.mostRecentClient(locals, peers);
  }

  private findClient(
    locals: Map<string, LocalClient> | undefined,
    peers: Map<string, PeerClientRecord> | undefined,
    clientId: string
  ): { kind: 'local'; clientId: string } | { kind: 'peer'; serverId: string; clientId: string } | null {
    if (locals?.has(clientId)) {
      return { kind: 'local', clientId };
    }

    const peer = peers?.get(clientId);

    return peer ? { kind: 'peer', serverId: peer.serverId, clientId } : null;
  }

  private mostRecentClient(
    locals: Map<string, LocalClient> | undefined,
    peers: Map<string, PeerClientRecord> | undefined
  ): { kind: 'local'; clientId: string } | { kind: 'peer'; serverId: string; clientId: string } | null {
    const candidates = [
      ...[...(locals?.values() ?? [])].map((client) => ({ kind: 'local' as const, clientId: client.clientId, lastActiveAt: client.lastActiveAt })),
      ...[...(peers?.values() ?? [])].map((peer) => ({
        kind: 'peer' as const,
        serverId: peer.serverId,
        clientId: peer.clientId,
        lastActiveAt: peer.lastActiveAt
      }))
    ];
    if (!candidates.length) {
      return null;
    }

    const best = candidates.reduce((current, candidate) => (candidate.lastActiveAt > current.lastActiveAt ? candidate : current));

    return best.kind === 'local' ? { kind: 'local', clientId: best.clientId } : { kind: 'peer', serverId: best.serverId, clientId: best.clientId };
  }

  private callLocalClient(ownerId: string, clientId: string, request: ClientBridgeCallRequest): Promise<ClientBridgeAnswer> {
    const client = this.localClients.get(ownerId)?.get(clientId);
    if (!client) {
      return Promise.resolve({
        isOk: false,
        error: { name: 'Error', message: 'Your Desktop app disconnected before completing the action.' }
      });
    }

    let pending = this.pendingByOwner.get(ownerId);
    if (!pending) {
      pending = new Map();
      this.pendingByOwner.set(ownerId, pending);
    }

    const maxInFlight = this.parts.maxInFlightPerUser ?? CLIENT_BRIDGE_LIMITS.maxInFlightPerUser;
    if (pending.size >= maxInFlight) {
      return Promise.resolve({
        isOk: false,
        error: { name: 'Error', message: 'Too many concurrent Desktop bridge calls.' }
      });
    }

    const frame: BridgeServerFrame = {
      type: 'call',
      id: request.id,
      feature: request.feature,
      method: request.method,
      threadId: request.threadId,
      args: request.args.map(encodeValue)
    };
    const serialized = JSON.stringify(frame);
    const maxFrameBytes = this.parts.maxFrameBytes ?? CLIENT_BRIDGE_LIMITS.maxFrameBytes;
    if (Buffer.byteLength(serialized) > maxFrameBytes) {
      return Promise.resolve({
        isOk: false,
        error: { name: 'Error', message: 'Desktop bridge request exceeds the maximum size limit.' }
      });
    }

    return new Promise<ClientBridgeAnswer>((resolve) => {
      const timeoutMs = this.parts.callTimeoutMs ?? CLIENT_BRIDGE_LIMITS.callTimeoutMs;
      const timer = setTimeout(() => {
        if (!pending?.delete(request.id)) {
          return;
        }

        this.sendCancelFrame(client, request.id);
        resolve({ isOk: false, error: { name: 'Error', message: 'Desktop bridge call timed out.' } });
      }, timeoutMs);
      timer.unref();

      pending!.set(request.id, { resolve, timer, clientId });
      try {
        client.socket.send(serialized);
      } catch (error) {
        clearTimeout(timer);
        pending!.delete(request.id);
        const message = error instanceof Error ? error.message : String(error);
        resolve({ isOk: false, error: { name: 'Error', message } });
      }
    });
  }

  private receiveAnswer(ownerId: string, frame: Extract<BridgeClientFrame, { type: 'answer' }>): void {
    const pending = this.pendingByOwner.get(ownerId);
    const entry = pending?.get(frame.id);
    if (!entry) {
      return;
    }

    pending!.delete(frame.id);
    clearTimeout(entry.timer);
    if (frame.isOk) {
      entry.resolve({ isOk: true, value: frame.value === undefined ? undefined : decodeValue(frame.value) });
    } else {
      entry.resolve({ isOk: false, error: frame.error });
    }
  }

  private cancelLocal(ownerId: string, callId: string): boolean {
    const pending = this.pendingByOwner.get(ownerId);
    const entry = pending?.get(callId);
    if (!entry) {
      return false;
    }

    pending!.delete(callId);
    clearTimeout(entry.timer);
    const client = this.localClients.get(ownerId)?.get(entry.clientId);
    if (client) {
      this.sendCancelFrame(client, callId);
    }

    entry.resolve({ isOk: false, error: { name: 'AbortError', message: 'The action was cancelled.' } });

    return true;
  }

  private failPendingForClient(ownerId: string, clientId: string, message: string): void {
    const pending = this.pendingByOwner.get(ownerId);
    if (!pending) {
      return;
    }

    for (const [callId, entry] of [...pending.entries()]) {
      if (entry.clientId !== clientId) {
        continue;
      }

      pending.delete(callId);
      clearTimeout(entry.timer);
      entry.resolve({ isOk: false, error: { name: 'Error', message } });
    }
  }

  private sendCancelFrame(client: LocalClient, callId: string): void {
    try {
      client.socket.send(JSON.stringify({ type: 'cancel', id: callId } satisfies BridgeServerFrame));
    } catch {
      // Socket is already closing.
    }
  }

  private broadcastAllPresence(): void {
    for (const ownerId of this.localClients.keys()) {
      this.broadcastPresence(ownerId);
    }
  }

  private broadcastPresence(ownerId: string): void {
    const { cluster } = this.parts;
    if (!cluster) {
      return;
    }

    const clients = [...(this.localClients.get(ownerId)?.values() ?? [])].map((client) => ({
      clientId: client.clientId,
      capabilities: client.capabilities,
      threadCapabilities: client.threadCapabilities,
      lastActiveAt: client.lastActiveAt
    }));
    cluster.publishNotice(CLUSTER_PRESENCE, { serverId: cluster.nodeId, ownerId, clients });
  }

  private updatePeerPresence(serverId: string, ownerId: string, clients: Omit<PeerClientRecord, 'serverId'>[]): void {
    let ownerPeers = this.peerClients.get(ownerId);
    if (!ownerPeers) {
      ownerPeers = new Map();
      this.peerClients.set(ownerId, ownerPeers);
    }

    for (const [clientId, peer] of [...ownerPeers.entries()]) {
      if (peer.serverId === serverId) {
        ownerPeers.delete(clientId);
      }
    }

    for (const client of clients) {
      ownerPeers.set(client.clientId, { serverId, ...client });
    }

    if (!ownerPeers.size) {
      this.peerClients.delete(ownerId);
    }

    this.parts.onCapabilitiesChanged?.(ownerId, this.snapshot(ownerId));
  }
}
