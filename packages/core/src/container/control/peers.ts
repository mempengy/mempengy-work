// What the control-plane servers on one database ask of each other through `Cluster`, so that it does not matter which of them a window or
// a container is connected to. (Events reach windows of other servers through the server's own event bus.) A server's `serverId` in its leases is its cluster node ID. With no cluster there is one server.
import { randomUUID } from 'node:crypto';
import type { Cluster } from '../../cluster';
import { reviveError } from '../../data/errors';
import { encodeFailure } from '../../data/dispatcher';
import { decodeMessage, decodeValue, encodeMessage, encodeValue, type DataResponse } from '../../data/wire';
import type { LentModel } from '../../chat-lends';
import type { CallTokens } from './call-tokens';
import type { WindowCall, ContainerHubParts } from './hub-parts';
import { ContainerRefusal } from './refusal';
import { lentModelOf, UndeliveredCall } from './pending-calls';

import type { TunnelRequest } from './tunnels';

const CALL = 'container:call';
const CHECK = 'container:check';
const CANCEL = 'container:cancel';
const WAITING = 'container:waiting';
const TUNNEL = 'container:tunnel';

/** How often a server that passed calls on looks whether their containers are still where they were. */
const HOLDER_CHECK_MS = 5000;
/** How long we wait for a peer to prove it is alive and holds the ready container before committing an at-most-once call. */
const PEER_CHECK_TIMEOUT_MS = 1500;

/** Which server holds a container. */
export interface Holder {
  serverId: string;
}

/** The calls passed on from here whose callers want to hear when they have to wait for a container, by user and call ID. */
export type WaitingCalls = Map<string, () => void>;

/** What goes along with a passed call, beside its arguments. The lend is encrypted: what servers tell each other passes through the database. */
interface PassedWith {
  lentModel: LentModel | null;
  lend: string | null;
  isSentNow: boolean;
  isForLiveOnly: boolean;
  isRepeatable: boolean;
  /** The server to tell when the call has to wait for a container. */
  waitToldTo: string | null;
}

export interface ForwardedCallParts {
  call: (request: WindowCall) => Promise<unknown>;
  /** Whether the user's container is connected here and takes calls. */
  isReady: (ownerId: string) => boolean;
  /** Sends a tunnel-open frame to a container connected to this server. */
  openTunnel?: (ownerId: string, request: TunnelRequest) => boolean;
  callTokens?: CallTokens;
  waiting: WaitingCalls;
}

/** Asks the peer replica holding the user's container to send a tunnel-open frame. */
export async function forwardTunnelRequest(cluster: Cluster, serverId: string, ownerId: string, request: TunnelRequest): Promise<boolean> {
  const result = await cluster.call(serverId, TUNNEL, [request], ownerId);

  return result === true;
}

const keyOf = (ownerId: string, id: unknown) => JSON.stringify([ownerId, id]);

/** Takes the window calls other servers pass here, where the user's container is, and the cancelling of them. */
export function serveForwardedCalls(cluster: Cluster, { call, isReady, openTunnel, callTokens, waiting }: ForwardedCallParts): void {
  const running = new Map<string, AbortController>();
  const tellWaiting = (serverId: string, ownerId: string, id: string) =>
    void cluster.call(serverId, WAITING, [id], ownerId).catch((error: unknown) => console.warn('[containers] Could not say that a call waits:', error));

  cluster.serve(
    async (method, args, ownerId) => {
      if (method === CHECK) {
        return isReady(ownerId);
      }

      if (method === TUNNEL) {
        const request = args[0] as TunnelRequest | undefined;

        return !!(request && openTunnel?.(ownerId, request));
      }

      if (method === WAITING) {
        waiting.get(keyOf(ownerId, args[0]))?.();

        return null;
      }

      if (method === CANCEL) {
        running.get(keyOf(ownerId, args[0]))?.abort();

        return null;
      }

      if (!isReady(ownerId)) {
        return encodeFailure(new UndeliveredCall('The session is reconnecting.'));
      }

      const [id, senderId, channel, sent, passed] = args as [string, string, string, unknown[], PassedWith];
      const controller = new AbortController();
      running.set(keyOf(ownerId, id), controller);
      try {
        const { lentModel, lend, isSentNow, isForLiveOnly, isRepeatable, waitToldTo } = passed;
        const value = await call({
          ownerId,
          senderId,
          channel,
          args: sent.map(decodeValue),
          signal: controller.signal,
          isSentNow,
          isForLiveOnly,
          isRepeatable,
          ...(waitToldTo ? { onWait: () => tellWaiting(waitToldTo, ownerId, id) } : {}),
          ...(lentModel ? { lentModel } : {}),
          ...(lend ? await callTokens?.takeLend(ownerId, lend) : {})
        });

        return encodeMessage({ isOk: true, value });
      } catch (error) {
        return encodeFailure(error);
      } finally {
        running.delete(keyOf(ownerId, id));
      }
    },
    (method) => method === CALL || method === CANCEL || method === CHECK || method === WAITING || method === TUNNEL
  );
}

interface WatchedCall {
  ownerId: string;
  serverId: string;
  isRepeatable: boolean;
  missed: number;
  reject: (error: Error) => void;
}

/** One shared timer per server that fails forwarded calls whose container moved or ended. */
export class HolderWatcher {
  private readonly watched = new Set<WatchedCall>();
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly leases: ContainerHubParts['leases'],
    private readonly checkMs: number = HOLDER_CHECK_MS
  ) {}

  watch({ serverId }: Holder, { ownerId, isRepeatable = false }: WindowCall): { lost: Promise<never>; stop: () => void } {
    let entry: WatchedCall;
    const lost = new Promise<never>((_resolve, reject) => {
      entry = { ownerId, serverId, isRepeatable, missed: 0, reject };
      this.watched.add(entry);
      this.ensureTimer();
    });

    return {
      lost,
      stop: () => {
        this.watched.delete(entry);
        if (!this.watched.size && this.timer) {
          clearInterval(this.timer);
          this.timer = undefined;
        }
      }
    };
  }

  close(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }

    this.watched.clear();
  }

  private ensureTimer(): void {
    if (this.timer) {
      return;
    }

    this.timer = setInterval(() => void this.check(), this.checkMs);
    this.timer.unref();
  }

  private async check(): Promise<void> {
    const owners = new Set([...this.watched].map((entry) => entry.ownerId));
    const current = new Map<string, Awaited<ReturnType<ContainerHubParts['leases']['current']>>>();
    for (const ownerId of owners) {
      try {
        current.set(ownerId, await this.leases.current(ownerId));
      } catch {
        // Skip this tick on transient DB error.
      }
    }

    for (const entry of [...this.watched]) {
      if (!current.has(entry.ownerId)) {
        continue;
      }

      const lease = current.get(entry.ownerId);
      entry.missed = lease?.serverId === entry.serverId ? 0 : entry.missed + 1;
      // Twice, so that an answer already on its way arrives first.
      if (entry.missed > 1) {
        this.watched.delete(entry);
        const reason = 'The container went to another server before it answered.';
        entry.reject(entry.isRepeatable ? new UndeliveredCall(reason) : new ContainerRefusal('unavailable', reason));
      }
    }
  }
}

type PassingParts = ContainerHubParts & Pick<ForwardedCallParts, 'waiting'> & { watcher: HolderWatcher };

/** Passes a call on once the holder proves it is alive and ready, so a dead peer never swallows an at-most-once call. */
export async function forwardToHolder(parts: PassingParts, holder: Holder, request: WindowCall): Promise<unknown> {
  const { cluster } = parts;
  if (!cluster) {
    throw new ContainerRefusal('unavailable', 'Another server holds this container and cannot be reached.');
  }

  const isReady = await cluster.call(holder.serverId, CHECK, [], { ownerId: request.ownerId, timeoutMs: PEER_CHECK_TIMEOUT_MS }).catch(() => false);
  if (isReady !== true) {
    throw new UndeliveredCall('The session is reconnecting.');
  }

  request.signal?.throwIfAborted();

  return forwardCall(parts, cluster, holder, request);
}

async function forwardCall(parts: PassingParts, cluster: Cluster, holder: Holder, request: WindowCall): Promise<unknown> {
  const { serverId } = holder;
  const { ownerId, senderId, channel, args, signal, isSentNow = false, isForLiveOnly = false, isRepeatable = false } = request;
  const id = randomUUID();
  const cancel = () => void cluster.call(serverId, CANCEL, [id], ownerId).catch((error: unknown) => console.warn('[containers] Could not cancel:', error));
  const lend = (await parts.callTokens?.passLend(request)) ?? null;
  const passed: PassedWith = {
    lentModel: lentModelOf(request) ?? null,
    lend,
    isSentNow,
    isForLiveOnly,
    isRepeatable,
    waitToldTo: request.onWait ? cluster.nodeId : null
  };
  signal?.throwIfAborted();
  const timeoutMs = (parts.callTimeoutMs ?? 600_000) + (parts.readyTimeoutMs ?? 120_000) + 10_000;
  const answered = cluster.call(serverId, CALL, [id, senderId, channel, args.map(encodeValue), passed], { ownerId, timeoutMs });
  // Sent after the call, on the same channel, so it cannot arrive first.
  signal?.addEventListener('abort', cancel, { once: true });
  const watch = parts.watcher.watch(holder, request);
  if (request.onWait) {
    parts.waiting.set(keyOf(ownerId, id), request.onWait);
  }

  try {
    const response = decodeMessage((await Promise.race([answered, watch.lost])) as string) as DataResponse;
    if (!response.isOk) {
      throw reviveError(response.error);
    }

    return response.value;
  } finally {
    watch.stop();
    parts.waiting.delete(keyOf(ownerId, id));
    signal?.removeEventListener('abort', cancel);
  }
}
