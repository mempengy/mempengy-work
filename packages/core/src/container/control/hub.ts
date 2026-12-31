// The event connections of the containers this server holds (docs/container-contract.md, "Events and window calls"): windows' calls go
// down with IDs and are sent again after a reconnect, events come up to the user's own windows, and a container is started for the first
// call that needs one and stopped when it has nothing to do.
import { decodeValue, encodeValue } from '../../data/wire';
import { CONTAINER_PROTOCOL_VERSION, containerFrame, type ContainerFrame, type ControlFrame, type NoticeTopic } from '../protocol';
import { deliverCall } from './delivery';
import type { ContainerIdentity } from './leases';
import { ContainerRefusal } from './refusal';
import type { ContainerHubParts, ContainerSocket, WindowCall } from './hub-parts';
import { forwardToHolder, forwardTunnelRequest, HolderWatcher, serveForwardedCalls, type Holder, type WaitingCalls } from './peers';
import { awaitReconnect, answerCall, failCalls, loseCalls, queueCall, sendCall, sendFrame, UndeliveredCall, type CallTarget } from './pending-calls';
import { waitForStop, type Stopping } from './stopping';
import type { TunnelRequest } from './tunnels';

const CLUSTER_NOTICE = 'container:notice';

export const IDLE_STOP_MS = 30 * 60_000;
export const PING_MS = 10_000;
const READY_TIMEOUT_MS = 2 * 60_000;
const STOP_GRACE_MS = 60_000;

/** Far above the longest thing a window waits for, such as installing a plugin. */
const CALL_TIMEOUT_MS = 10 * 60_000;

/** The channels a container may push to windows. The others are the control plane's or Desktop's. */
export const CONTAINER_EVENT_CHANNELS: ReadonlySet<string> = new Set([
  'chat:delta',
  'jobs:event',
  'mcp:waiting',
  'app:openExternal',
  'artifact:saved',
  'library:changed',
  'contrib:event'
]);

export type { ContainerHubParts, ContainerSocket, WindowCall } from './hub-parts';

type Status = Extract<ContainerFrame, { type: 'status' }>;

/** What this server knows of one user's container. */
interface Held extends CallTarget {
  identity: ContainerIdentity;
  /** The last event passed on: one sent again after a reconnect is not passed on twice. */
  sequence: number;
  status?: Status;
  /** Set while the container is stopping; settles when its lease has ended and another may start. */
  stopping?: Stopping;
}

const isWorking = ({ status, calls }: Held) => !!(status?.runningChats.length || status?.runningJobs || status?.waitingTimers || calls.size);
const isIdle = (container: Held) => container.isReady && !container.stopping && !isWorking(container);

export class ContainerHub {
  private readonly waiting: WaitingCalls = new Map();
  private readonly held = new Map<string, Held>();
  private readonly watcher: HolderWatcher;
  private readonly now: () => number;
  private isClosed = false;

  constructor(private readonly parts: ContainerHubParts) {
    this.now = parts.now ?? Date.now;
    this.watcher = new HolderWatcher(parts.leases, parts.holderCheckMs);
    if (parts.cluster) {
      serveForwardedCalls(parts.cluster, {
        call: (request) => this.deliver(request),
        isReady: (ownerId) => !!this.held.get(ownerId)?.isReady,
        openTunnel: (ownerId, request) => this.sendTunnelHere(ownerId, request),
        callTokens: parts.callTokens,
        waiting: this.waiting
      });
    }

    parts.cluster?.onNotice(CLUSTER_NOTICE, (body) => {
      const { ownerId, topic, payload } = body as { ownerId: string; topic: NoticeTopic; payload?: unknown };
      this.noticeHere(ownerId, topic, decodeValue(payload));
    });
  }

  /** Answers a window's call from the user's container, starting one if there is none. */
  async call(request: WindowCall): Promise<unknown> {
    try {
      return await this.deliver(request);
    } catch (error) {
      if (!(error instanceof ContainerRefusal && error.code === 'version')) {
        throw error;
      }

      return this.deliver(request);
    }
  }

  /** Only the rejected epoch's waiting calls may retry. No call has reached the incompatible image. */
  refuseImage(ownerId: string, epoch: number): void {
    const container = this.held.get(ownerId);
    if (container?.identity.epoch === epoch) {
      this.held.delete(ownerId);
      failCalls(container, new ContainerRefusal('version', 'The container image does not fit this server.'));
    }
  }

  private deliver(request: WindowCall): Promise<unknown> {
    const { leases, readyTimeoutMs = READY_TIMEOUT_MS } = this.parts;

    return deliverCall({ leases, readyTimeoutMs, isClosed: () => this.isClosed, send: (call, waitMs) => this.send(call, waitMs) }, request);
  }

  private async send(request: WindowCall, readyTimeoutMs: number): Promise<unknown> {
    const reached = await this.reach(request.ownerId);
    request.signal?.throwIfAborted();
    if ('serverId' in reached) {
      return forwardToHolder({ ...this.parts, waiting: this.waiting, watcher: this.watcher }, reached, request);
    }

    const { container } = reached;
    const tokensFor = async () => (await this.parts.callTokens?.forContainer(container.identity, request)) ?? {};

    return queueCall(container, request, tokensFor, { readyTimeoutMs, callTimeoutMs: this.parts.callTimeoutMs ?? CALL_TIMEOUT_MS, now: this.now });
  }

  /** Takes a container's event connection, whose credential the caller has checked. */
  attach(socket: ContainerSocket, identity: ContainerIdentity): void {
    const container = this.heldFor(identity);
    if (container.identity.epoch !== identity.epoch) {
      socket.send(JSON.stringify({ type: 'stop', reason: 'replaced', deadlineAt: this.now() } satisfies ControlFrame));
      socket.close();

      return;
    }

    container.socket?.close();
    container.socket = socket;
    container.isReady = false;

    const sign = () => this.signOfLife(container, socket, identity);
    // One frame at a time: each waits for the database, which may answer a later one first, and an event passed over is lost.
    let turn = sign().catch((error: unknown) => console.warn('[containers] Could not take a connection:', error));
    const ping = setInterval(() => sendFrame(container, { type: 'ping' }), PING_MS);
    ping.unref();

    socket.on('message', (message) => {
      let frame: ContainerFrame;
      try {
        frame = containerFrame.parse(JSON.parse(String(message)));
      } catch {
        socket.close();

        return;
      }

      // A sign of life is anything it says; the lease also tells whether it is still the user's.
      turn = turn
        .then(sign)
        .then(() => (container.socket === socket ? this.receive(container, frame, identity) : undefined))
        .catch((error: unknown) => console.warn('[containers] Could not take a message:', error));
    });
    // A frame that is too large or broken. The socket closes itself; unheard, the error would end the server.
    socket.on('error', (error) => console.warn('[containers] A connection failed:', error.message));
    socket.on('close', () => {
      clearInterval(ping);
      if (container.socket === socket) {
        container.socket = undefined;
        container.isReady = false;
        awaitReconnect(container);
        // A container that was told to stop and hangs up has done so.
        void container.stopping?.finish();
      }
    });
  }

  /** Tells the user's container to finish and exit. Calls that arrive until it has wait, and get a new one. */
  stop(ownerId: string, reason: Extract<ControlFrame, { type: 'stop' }>['reason']): void {
    const container = this.held.get(ownerId);
    if (!container?.socket || container.stopping) {
      return;
    }

    const grace = this.parts.stopGraceMs ?? STOP_GRACE_MS;
    container.stopping = waitForStop(grace, async () => {
      try {
        await this.parts.leases.end(ownerId, container.identity.epoch);
      } catch (error) {
        console.warn('[containers] Could not end a stopped container’s lease:', error);
      } finally {
        container.socket?.close();
        if (this.held.get(ownerId) === container) {
          this.held.delete(ownerId);
        }

        loseCalls(container, new ContainerRefusal('unavailable', 'The container stopped before it answered.'));
      }
    });
    sendFrame(container, { type: 'stop', reason, deadlineAt: this.now() + grace });
  }

  /** Tells the user's container, on whichever server it is, that something it holds a copy of changed. */
  notify(ownerId: string, topic: NoticeTopic, payload?: unknown): void {
    this.noticeHere(ownerId, topic, payload);
    this.parts.cluster?.publishNotice(CLUSTER_NOTICE, { ownerId, topic, payload: payload === undefined ? undefined : encodeValue(payload) });
  }

  /** Whether the user's container has its connection to this server. */
  isConnected(ownerId: string): boolean {
    return !!this.held.get(ownerId)?.socket;
  }

  /** Sends a tunnel-open frame to the user's live container, either directly or via the peer replica holding it. */
  async requestTunnel(ownerId: string, request: TunnelRequest): Promise<boolean> {
    if (this.sendTunnelHere(ownerId, request)) {
      return true;
    }

    const { cluster, leases, server } = this.parts;
    if (!cluster || !request.serverUrl) {
      return false;
    }

    const lease = await leases.current(ownerId);
    if (!lease || lease.state !== 'ready' || lease.serverId === server.serverId) {
      return false;
    }

    return forwardTunnelRequest(cluster, lease.serverId, ownerId, request);
  }

  private sendTunnelHere(ownerId: string, request: TunnelRequest): boolean {
    const container = this.held.get(ownerId);
    if (!container?.isReady || !container.socket || container.stopping) {
      return false;
    }

    sendFrame(container, {
      type: 'tunnel',
      id: request.id,
      threadId: request.threadId,
      port: request.port,
      ...(request.serverUrl ? { serverUrl: request.serverUrl } : {})
    });

    return true;
  }

  /** Whether the user has a container ready to answer a `live` call. */
  async isLive(ownerId: string): Promise<boolean> {
    if (this.held.get(ownerId)?.stopping) {
      return false;
    }

    const lease = await this.parts.leases.current(ownerId);

    return lease?.state === 'ready';
  }

  /** The chats the user's container says it is running, on whichever server it is. */
  async runningChats(ownerId: string): Promise<readonly string[]> {
    const lease = await this.parts.leases.current(ownerId);

    return lease?.runningChats ?? [];
  }

  /** To be run every few seconds: ends leases that fell silent and stops containers with nothing to do. */
  async sweep(): Promise<void> {
    for (const { ownerId, epoch } of await this.parts.leases.sweep()) {
      const container = this.held.get(ownerId);
      if (container?.identity.epoch === epoch) {
        container.socket?.close();
        this.held.delete(ownerId);
        loseCalls(container, new ContainerRefusal('unavailable', 'The container stopped answering.'));
      }
    }

    await this.letGoOfMoved();
    const idleStopMs = this.parts.idleStopMs ?? IDLE_STOP_MS;
    for (const [ownerId, container] of this.held) {
      if (isIdle(container) && this.now() - container.busyAt >= idleStopMs) {
        this.stop(ownerId, 'idle');
      }
    }
  }

  /**
   * Lets the containers go without stopping them: a server that restarts finds its containers again, with what they were doing. One
   * that is not found again exits by itself.
   */
  close(): void {
    this.isClosed = true;
    this.watcher.close();
    for (const container of this.held.values()) {
      loseCalls(container, new ContainerRefusal('unavailable', 'This server is shutting down.'));
      container.socket?.close();
    }

    this.held.clear();
  }

  /** Forgets the containers that connected to another server since, or whose lease another server ended. */
  private async letGoOfMoved(): Promise<void> {
    const { leases, server } = this.parts;
    for (const [ownerId, container] of this.held) {
      if (container.socket || container.stopping) {
        continue;
      }

      const lease = await leases.current(ownerId);
      const isStillHere = lease?.epoch === container.identity.epoch && lease.serverId === server.serverId;
      if (!isStillHere && !container.socket && this.held.get(ownerId) === container) {
        this.held.delete(ownerId);
        loseCalls(container, new ContainerRefusal('unavailable', 'The container went to another server before it answered.'));
      }
    }
  }

  private heldFor(identity: ContainerIdentity): Held {
    let container = this.held.get(identity.ownerId);
    if (!container || container.identity.epoch < identity.epoch) {
      const older = container;
      container = { identity, isReady: false, calls: new Map(), sending: Promise.resolve(), sequence: 0, busyAt: this.now() };
      this.held.set(identity.ownerId, container);
      // A newer container knows nothing of the calls of the one before it.
      loseCalls(older, new ContainerRefusal('unavailable', 'The container was replaced before it answered.'));
    }

    return container;
  }

  /** The user's container on this server, started if there is none; or the server that holds it. */
  private async reach(ownerId: string): Promise<{ container: Held } | Holder> {
    const { leases, server } = this.parts;
    const lease = await leases.current(ownerId);
    const here = this.held.get(ownerId);
    // One that hung up here may have connected to another server.
    if (lease && here?.identity.epoch === lease.epoch && (here.socket || lease.serverId === server.serverId)) {
      if (!here.stopping) {
        return { container: here };
      }

      await here.stopping.ended;

      return this.reach(ownerId);
    }

    if (lease && lease.serverId !== server.serverId) {
      if (lease.state !== 'ready') {
        throw new UndeliveredCall('The session is starting.');
      }

      return { serverId: lease.serverId };
    }

    const start = await leases.start(ownerId, server);
    if (!start.isStarted) {
      if (start.serverId !== server.serverId) {
        if (!start.isReady) {
          throw new UndeliveredCall('The session is starting.');
        }

        return { serverId: start.serverId };
      }

      return { container: this.heldFor({ ownerId, containerId: start.containerId, epoch: start.epoch }) };
    }

    const container = this.heldFor({ ownerId, containerId: start.containerId, epoch: start.epoch });
    await this.provision(ownerId, container, start.joinToken, start.containerId);

    return { container };
  }

  private async provision(ownerId: string, container: Held, joinToken: string, containerId: string): Promise<void> {
    const { leases, server, provisioner, usernameOf, startContextOf } = this.parts;
    try {
      const startContext = (await startContextOf?.(ownerId)) ?? {};
      const username = startContext.username ?? usernameOf?.(ownerId);
      await leases.provision(container.identity, () =>
        provisioner.start({
          role: 'agent',
          containerId,
          ownerId,
          workspaceId: ownerId,
          label: 'Container',
          hubUrl: server.serverUrl,
          joinToken,
          ...(startContext.identity ? { identity: startContext.identity } : {}),
          ...(startContext.locations?.length ? { locations: startContext.locations } : {}),
          ...(startContext.workspaceRoot ? { workspaceRoot: startContext.workspaceRoot } : {}),
          ...(startContext.profile ? { profile: startContext.profile } : {}),
          ...(username ? { username } : {})
        })
      );
    } catch (error) {
      await leases.end(ownerId, container.identity.epoch);
      this.held.delete(ownerId);
      failCalls(container, error as Error);
      throw error;
    }
  }

  private noticeHere(ownerId: string, topic: NoticeTopic, payload?: unknown): void {
    const container = this.held.get(ownerId);
    if (container) {
      sendFrame(container, { type: 'notice', topic, ...(payload === undefined ? {} : { payload: encodeValue(payload) }) });
    }
  }

  private async signOfLife(container: Held, socket: ContainerSocket, identity: ContainerIdentity): Promise<void> {
    if (!(await this.parts.leases.touch(identity, { server: this.parts.server }))) {
      sendFrame(container, { type: 'stop', reason: 'replaced', deadlineAt: this.now() });
      socket.close();
    }
  }

  private async receive(container: Held, frame: ContainerFrame, identity: ContainerIdentity): Promise<void> {
    switch (frame.type) {
      case 'hello':
        if (frame.protocolVersion !== CONTAINER_PROTOCOL_VERSION) {
          container.socket?.close();
        } else {
          sendFrame(container, { type: 'welcome' });
        }

        break;
      case 'ready':
        await this.takeReady(container, identity);
        break;
      case 'answer':
        answerCall(container, frame, this.now);
        break;
      case 'event':
        this.takeEvent(identity, container, frame);
        break;
      case 'status':
        await this.takeStatus(container, frame, identity);
        break;
      case 'clientCall':
        void this.takeClientCall(container, frame, identity);
        break;
      case 'clientCancel':
        this.parts.clientBridgeCancel?.(identity.ownerId, frame.id);
        break;
      default:
        break;
    }
  }

  private async takeClientCall(container: Held, frame: Extract<ContainerFrame, { type: 'clientCall' }>, identity: ContainerIdentity): Promise<void> {
    const handler = this.parts.clientBridgeCall;
    if (!handler) {
      sendFrame(container, {
        type: 'clientAnswer',
        id: frame.id,
        isOk: false,
        error: { name: 'Error', message: 'Desktop client bridge is not available on this server.' }
      });

      return;
    }

    const answer = await handler(identity.ownerId, {
      id: frame.id,
      feature: frame.feature,
      method: frame.method,
      threadId: frame.threadId,
      args: frame.args.map(decodeValue)
    });
    if (answer.isOk) {
      sendFrame(container, {
        type: 'clientAnswer',
        id: frame.id,
        isOk: true,
        ...(answer.value === undefined ? {} : { value: encodeValue(answer.value) })
      });
    } else {
      sendFrame(container, { type: 'clientAnswer', id: frame.id, isOk: false, error: answer.error });
    }
  }

  private async takeReady(container: Held, identity: ContainerIdentity): Promise<void> {
    container.isReady = true;
    for (const pending of container.calls.values()) {
      sendCall(container, pending);
    }

    await this.parts.leases.touch(identity, { isReady: true, server: this.parts.server });
  }

  private async takeStatus(container: Held, frame: Status, identity: ContainerIdentity): Promise<void> {
    if (JSON.stringify(container.status?.runningChats) !== JSON.stringify(frame.runningChats)) {
      await this.parts.leases.setRunningChats(identity, frame.runningChats);
    }

    container.status = frame;
    if (frame.runningChats.length || frame.runningJobs || frame.waitingTimers) {
      container.busyAt = this.now();
    }
  }

  private takeEvent(identity: ContainerIdentity, container: Held, frame: Extract<ContainerFrame, { type: 'event' }>): void {
    if (frame.sequence > container.sequence) {
      container.sequence = frame.sequence;
      if (CONTAINER_EVENT_CHANNELS.has(frame.channel)) {
        this.parts.sendToWindows(identity.ownerId, frame.senderId, frame.channel, decodeValue(frame.payload));
      } else {
        console.warn(`[containers] Dropped an event on ${frame.channel}, which a container may not send.`);
      }
    }

    sendFrame(container, { type: 'received', sequence: frame.sequence });
  }
}
