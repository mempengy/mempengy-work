// The event connections of the containers this server holds (docs/container-contract.md, "Events and window calls"): windows' calls go
// down with IDs and are sent again after a reconnect, events come up to the user's own windows, and a container is started for the first
// call that needs one and stopped when it has nothing to do.
import type { ModelLend } from '@mempengy/shared/model-lend';
import type { Cluster } from '../../cluster';
import { decodeValue, encodeValue } from '../../data/wire';
import type { ComputeProvisioner } from '../../provisioning/types';
import { CONTAINER_PROTOCOL_VERSION, containerFrame, type ContainerFrame, type ControlFrame, type NoticeTopic } from '../protocol';
import type { ContainerIdentity, ContainerLeases, ServerAddress } from './leases';
import { ContainerRefusal } from './refusal';
import { forwardCall, serveForwardedCalls } from './peers';
import { queueCall, sendFrame, type PendingCall } from './pending-calls';
import { waitForStop, type Stopping } from './stopping';

const CLUSTER_RUNNING = 'container:running';
const CLUSTER_NOTICE = 'container:notice';

export const IDLE_STOP_MS = 30 * 60_000;
export const PING_MS = 10_000;
const READY_TIMEOUT_MS = 2 * 60_000;
const STOP_GRACE_MS = 60_000;
/** How much longer than the server it passes a call to a server waits, so that the answer to a call given up there still arrives. */
const FORWARD_MARGIN_MS = 10_000;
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

/** A WebSocket, as much of it as the hub uses. */
export interface ContainerSocket {
  send(text: string): void;
  close(): void;
  on(event: 'message', listener: (message: Buffer | string) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface WindowCall {
  /** A key lent with this call, which the server took only over a connection that keeps it private. It stays on this server. */
  lend?: ModelLend;
  ownerId: string;
  senderId: string;
  channel: string;
  args: unknown[];
  signal?: AbortSignal;
}

export interface ContainerHubParts {
  leases: ContainerLeases;
  server: ServerAddress;
  provisioner: ComputeProvisioner;
  cluster?: Cluster;
  /** To one window of the user's, or to all of them. */
  sendToWindows: (ownerId: string, senderId: string | null, channel: string, payload: unknown) => void;
  idleStopMs?: number;
  readyTimeoutMs?: number;
  /** How long a window's call may take before it is given up and cancelled. */
  callTimeoutMs?: number;
  stopGraceMs?: number;
  now?: () => number;
  /** Told which of a user's chats their container is running, and none when it is gone. */
  onRunningChats?: (ownerId: string, runningChats: readonly string[]) => void;
  /** Sees each event of a container on its way to the windows, and returns what they are sent. */
  onEvent?: (ownerId: string, channel: string, payload: unknown) => unknown;
  /** Sees each window call that goes to a container held here, before it is sent. */
  onCall?: (request: WindowCall) => Promise<void>;
}

type Status = Extract<ContainerFrame, { type: 'status' }>;

/** What this server knows of one user's container. */
interface Held {
  epoch: number;
  socket?: ContainerSocket;
  isReady: boolean;
  calls: Map<string, PendingCall>;
  /** The last event passed on: one sent again after a reconnect is not passed on twice. */
  sequence: number;
  status?: Status;
  busyAt: number;
  /** Set while the container is stopping; settles when its lease has ended and another may start. */
  stopping?: Stopping;
}

const isWorking = ({ status, calls }: Held) => !!(status?.runningChats.length || status?.runningJobs || status?.waitingTimers || calls.size);
const isIdle = (container: Held) => container.isReady && !container.stopping && !isWorking(container);

function failCalls(container: Held | undefined, error: Error): void {
  for (const call of container?.calls.values() ?? []) {
    call.reject(error);
  }

  container?.calls.clear();
}

export class ContainerHub {
  private readonly held = new Map<string, Held>();
  private readonly now: () => number;
  /** The chats running in containers other servers hold. */
  private readonly runningElsewhere = new Map<string, readonly string[]>();

  constructor(private readonly parts: ContainerHubParts) {
    this.now = parts.now ?? Date.now;
    if (parts.cluster) {
      serveForwardedCalls(parts.cluster, (request) => this.call(request));
    }

    parts.cluster?.onNotice(CLUSTER_RUNNING, (body) => {
      const { ownerId, runningChats } = body as { ownerId: string; runningChats: string[] };
      this.runningElsewhere.set(ownerId, runningChats);
    });
    parts.cluster?.onNotice(CLUSTER_NOTICE, (body) => {
      const { ownerId, topic, payload } = body as { ownerId: string; topic: NoticeTopic; payload?: unknown };
      this.noticeHere(ownerId, topic, decodeValue(payload));
    });
  }

  /** Answers a window's call from the user's container, starting one if there is none. */
  async call(request: WindowCall): Promise<unknown> {
    const reached = await this.reach(request.ownerId);
    if ('container' in reached) {
      await this.parts.onCall?.(request);
      const { readyTimeoutMs = READY_TIMEOUT_MS, callTimeoutMs = CALL_TIMEOUT_MS } = this.parts;

      return queueCall(reached.container, request, { readyTimeoutMs, callTimeoutMs, now: this.now });
    }

    if (!this.parts.cluster) {
      throw new ContainerRefusal('unavailable', 'Another server holds this container and cannot be reached.');
    }

    const { callTimeoutMs = CALL_TIMEOUT_MS, readyTimeoutMs = READY_TIMEOUT_MS } = this.parts;

    return forwardCall(this.parts.cluster, reached.serverId, request, callTimeoutMs + readyTimeoutMs + FORWARD_MARGIN_MS);
  }

  /** Takes a container's event connection, whose credential the caller has checked. */
  attach(socket: ContainerSocket, identity: ContainerIdentity): void {
    const { ownerId } = identity;
    const container = this.heldFor(ownerId, identity.epoch);
    if (container.epoch !== identity.epoch) {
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
        await this.parts.leases.end(ownerId, container.epoch);
      } catch (error) {
        console.warn('[containers] Could not end a stopped container’s lease:', error);
      } finally {
        container.socket?.close();
        if (this.held.get(ownerId) === container) {
          this.held.delete(ownerId);
          this.tellRunning(ownerId, []);
        }

        failCalls(container, new ContainerRefusal('unavailable', 'The container stopped before it answered.'));
      }
    });
    sendFrame(container, { type: 'stop', reason, deadlineAt: this.now() + grace });
  }

  /** Tells the user's container, on whichever server it is, that something it holds a copy of changed. */
  notify(ownerId: string, topic: NoticeTopic, payload?: unknown): void {
    this.noticeHere(ownerId, topic, payload);
    this.parts.cluster?.publishNotice(CLUSTER_NOTICE, { ownerId, topic, payload: payload === undefined ? undefined : encodeValue(payload) });
  }

  /** Whether the user has a container ready to answer a `live` call. */
  async isLive(ownerId: string): Promise<boolean> {
    if (this.held.get(ownerId)?.stopping) {
      return false;
    }

    const lease = await this.parts.leases.current(ownerId);

    return lease?.state === 'ready';
  }

  runningChats(ownerId: string): readonly string[] {
    return this.held.get(ownerId)?.status?.runningChats ?? this.runningElsewhere.get(ownerId) ?? [];
  }

  /** To be run every few seconds: ends leases that fell silent and stops containers with nothing to do. */
  async sweep(): Promise<void> {
    for (const { ownerId, epoch } of await this.parts.leases.sweep()) {
      this.runningElsewhere.delete(ownerId);
      const container = this.held.get(ownerId);
      if (container?.epoch === epoch) {
        container.socket?.close();
        failCalls(container, new ContainerRefusal('unavailable', 'The container stopped answering.'));
        this.held.delete(ownerId);
        this.tellRunning(ownerId, []);
      }
    }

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
    for (const container of this.held.values()) {
      failCalls(container, new ContainerRefusal('unavailable', 'This server is shutting down.'));
      container.socket?.close();
    }

    this.held.clear();
  }

  private heldFor(ownerId: string, epoch: number): Held {
    let container = this.held.get(ownerId);
    if (!container || container.epoch < epoch) {
      // A newer container knows nothing of the calls of the one before it.
      failCalls(container, new ContainerRefusal('unavailable', 'The container was replaced before it answered.'));
      container = { epoch, isReady: false, calls: new Map(), sequence: 0, busyAt: this.now() };
      this.held.set(ownerId, container);
    }

    return container;
  }

  /** The user's container on this server, started if there is none; or the server that holds it. */
  private async reach(ownerId: string): Promise<{ container: Held } | { serverId: string }> {
    const { leases, server } = this.parts;
    const lease = await leases.current(ownerId);
    const here = this.held.get(ownerId);
    if (lease && here?.epoch === lease.epoch) {
      if (!here.stopping) {
        return { container: here };
      }

      await here.stopping.ended;

      return this.reach(ownerId);
    }

    if (lease && lease.serverId !== server.serverId) {
      return { serverId: lease.serverId };
    }

    const start = await leases.start(ownerId, server);
    if (!start.isStarted) {
      return start.serverId === server.serverId ? { container: this.heldFor(ownerId, start.epoch) } : { serverId: start.serverId };
    }

    const container = this.heldFor(ownerId, start.epoch);
    await this.provision(ownerId, container, start.joinToken);

    return { container };
  }

  private async provision(ownerId: string, container: Held, joinToken: string): Promise<void> {
    const { leases, server, provisioner } = this.parts;
    try {
      await provisioner.start({ role: 'agent', ownerId, workspaceId: ownerId, label: 'Container', hubUrl: server.serverUrl, joinToken });
    } catch (error) {
      await leases.end(ownerId, container.epoch);
      this.held.delete(ownerId);
      failCalls(container, error as Error);
      throw error;
    }
  }

  private tellRunning(ownerId: string, runningChats: readonly string[]): void {
    this.parts.onRunningChats?.(ownerId, runningChats);
    this.parts.cluster?.publishNotice(CLUSTER_RUNNING, { ownerId, runningChats });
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

  private receive(container: Held, frame: ContainerFrame, identity: ContainerIdentity): void {
    switch (frame.type) {
      case 'hello':
        if (frame.protocolVersion !== CONTAINER_PROTOCOL_VERSION) {
          container.socket?.close();
        } else {
          sendFrame(container, { type: 'welcome' });
        }

        break;
      case 'ready':
        this.takeReady(container, identity);
        break;
      case 'answer':
        this.takeAnswer(container, frame);
        break;
      case 'event':
        this.takeEvent(identity.ownerId, container, frame);
        break;
      case 'status':
        container.status = frame;
        this.tellRunning(identity.ownerId, frame.runningChats);
        if (frame.runningChats.length || frame.runningJobs || frame.waitingTimers) {
          container.busyAt = this.now();
        }

        break;
      default:
        break;
    }
  }

  private takeReady(container: Held, identity: ContainerIdentity): void {
    container.isReady = true;
    void this.parts.leases.touch(identity, { isReady: true, server: this.parts.server });
    for (const pending of container.calls.values()) {
      sendFrame(container, pending.frame);
    }
  }

  private takeAnswer(container: Held, frame: Extract<ContainerFrame, { type: 'answer' }>): void {
    const pending = container.calls.get(frame.id);
    container.busyAt = this.now();
    if (frame.isOk) {
      pending?.resolve(decodeValue(frame.value));
    } else {
      pending?.reject(Object.assign(new Error(frame.error.message), { name: frame.error.name }, frame.error.details));
    }
  }

  private takeEvent(ownerId: string, container: Held, frame: Extract<ContainerFrame, { type: 'event' }>): void {
    if (frame.sequence > container.sequence) {
      container.sequence = frame.sequence;
      if (CONTAINER_EVENT_CHANNELS.has(frame.channel)) {
        const payload = decodeValue(frame.payload);
        this.parts.sendToWindows(ownerId, frame.senderId, frame.channel, this.parts.onEvent ? this.parts.onEvent(ownerId, frame.channel, payload) : payload);
      } else {
        console.warn(`[containers] Dropped an event on ${frame.channel}, which a container may not send.`);
      }
    }

    sendFrame(container, { type: 'received', sequence: frame.sequence });
  }
}
