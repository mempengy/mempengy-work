// What the control-plane servers on one database ask of each other through `Cluster`, so that it does not matter which of them a window or
// a container is connected to. (Events reach windows of other servers through the server's own event bus.) A server's `serverId` in its leases is its cluster node ID. With no cluster there is one server.
import { randomUUID } from 'node:crypto';
import type { OAuthCallbackHub } from '../../agent/mcp-auth';
import type { Cluster } from '../../cluster';
import { reviveError } from '../../data/errors';
import { encodeFailure } from '../../data/dispatcher';
import { decodeMessage, decodeValue, encodeMessage, encodeValue, type DataResponse } from '../../data/wire';
import type { LentModel } from '../../chat-lends';
import type { CallTokens } from './call-tokens';
import type { WindowCall, ContainerHubParts } from './hub-parts';
import { ContainerRefusal } from './refusal';
import { lentModelOf, UndeliveredCall } from './pending-calls';

const CALL = 'container:call';
const CHECK = 'container:check';
const CANCEL = 'container:cancel';
const WAITING = 'container:waiting';
const SIGN_IN = 'container:signIn';
const SIGN_IN_NOTICE = 'container:signInStarted';
/** Longer than a connector waits for the person to come back from signing in. */
const SIGN_IN_KEEP_MS = 10 * 60_000;

/** How often a server that passed a call on looks whether the container is still where it was. */
const HOLDER_CHECK_MS = 5000;
/** How long a server asked whether a container is ready waits for it to be. */
const READY_WAIT_MS = 1000;
const READY_PAUSE_MS = 50;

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
  callTokens?: CallTokens;
  waiting: WaitingCalls;
}

const keyOf = (ownerId: string, id: unknown) => JSON.stringify([ownerId, id]);

/** Takes the window calls other servers pass here, where the user's container is, and the cancelling of them. */
export function serveForwardedCalls(cluster: Cluster, { call, isReady, callTokens, waiting }: ForwardedCallParts): void {
  const running = new Map<string, AbortController>();
  const tellWaiting = (serverId: string, ownerId: string, id: string) =>
    void cluster.call(serverId, WAITING, [id], ownerId).catch((error: unknown) => console.warn('[containers] Could not say that a call waits:', error));
  const waitUntilReady = async (ownerId: string) => {
    const givenUpAt = Date.now() + READY_WAIT_MS;
    while (!isReady(ownerId) && Date.now() < givenUpAt) {
      await new Promise((resolve) => setTimeout(resolve, READY_PAUSE_MS));
    }

    return isReady(ownerId);
  };

  cluster.serve(
    async (method, args, ownerId) => {
      if (method === CHECK) {
        return waitUntilReady(ownerId);
      }

      if (method === WAITING) {
        waiting.get(keyOf(ownerId, args[0]))?.();

        return null;
      }

      if (method === CANCEL) {
        running.get(keyOf(ownerId, args[0]))?.abort();

        return null;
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
    (method) => method === CALL || method === CANCEL || method === CHECK || method === WAITING
  );
}

type PassingParts = ContainerHubParts & Pick<ForwardedCallParts, 'waiting'>;

/**
 * Passes a call on once the holder says that the container is ready there, so that a holder that is lost while the container is on its
 * way never had the call, and it can go to the next one.
 */
export async function forwardToHolder(parts: PassingParts, holder: Holder, request: WindowCall): Promise<unknown> {
  const { cluster } = parts;
  if (!cluster) {
    throw new ContainerRefusal('unavailable', 'Another server holds this container and cannot be reached.');
  }

  const isReady = await cluster.call(holder.serverId, CHECK, [], { ownerId: request.ownerId, timeoutMs: READY_WAIT_MS + 2000 }).catch(() => false);
  if (isReady !== true) {
    throw new UndeliveredCall('The session is reconnecting.');
  }

  request.signal?.throwIfAborted();

  return forwardCall(parts, cluster, holder, request);
}

/** Fails once the user's container is no longer at the server the call was passed to: that server may be gone, and with it the answer. */
function watchHolder({ leases, holderCheckMs = HOLDER_CHECK_MS }: ContainerHubParts, { serverId }: Holder, { ownerId, isRepeatable }: WindowCall) {
  let timer: NodeJS.Timeout;
  const lost = new Promise<never>((_resolve, reject) => {
    let missed = 0;
    timer = setInterval(() => {
      void leases.current(ownerId).then(
        (lease) => {
          missed = lease?.serverId === serverId ? 0 : missed + 1;
          // Twice, so that an answer already on its way arrives first.
          if (missed > 1) {
            const reason = 'The container went to another server before it answered.';
            reject(isRepeatable ? new UndeliveredCall(reason) : new ContainerRefusal('unavailable', reason));
          }
        },
        () => undefined
      );
    }, holderCheckMs);
    timer.unref();
  });

  return { lost, stop: () => clearInterval(timer) };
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
  const watch = watchHolder(parts, holder, request);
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

/**
 * Where a connector's sign-in comes back to. The server that began it waits for it in memory, and the browser may arrive at any server:
 * each is told which one a sign-in's `state` belongs to.
 */
export class SignInReturns {
  private readonly elsewhere = new Map<string, { serverId: string; ownerId: string; at: number }>();

  constructor(
    private readonly hub: OAuthCallbackHub | undefined,
    private readonly cluster: Cluster | undefined,
    private readonly now: () => number = Date.now
  ) {
    cluster?.onNotice(SIGN_IN_NOTICE, (body) => {
      const { state, serverId, ownerId } = body as { state: string; serverId: string; ownerId: string };
      this.forgetOld();
      this.elsewhere.set(state, { serverId, ownerId, at: this.now() });
    });
    cluster?.serve(
      async (_method, [address]) => this.here(new URL(String(address))),
      (method) => method === SIGN_IN
    );
  }

  /** A page to sign in at is about to open: what it will come back with is waited for here. */
  begun(ownerId: string, page: string): void {
    const state = URL.canParse(page) ? new URL(page).searchParams.get('state') : null;
    if (state && this.hub && this.cluster) {
      this.cluster.publishNotice(SIGN_IN_NOTICE, { state, serverId: this.cluster.nodeId, ownerId });
    }
  }

  /** The page the browser is shown when it comes back to `address`, on whichever server it does. */
  async finish(address: URL): Promise<{ status: number; html: string }> {
    const holder = this.elsewhere.get(address.searchParams.get('state') ?? '');
    if (!holder || !this.cluster) {
      return this.here(address);
    }

    try {
      return (await this.cluster.call(holder.serverId, SIGN_IN, [address.href], holder.ownerId)) as { status: number; html: string };
    } catch (error) {
      console.warn('[containers] Could not finish a sign-in:', error);

      return { status: 502, html: 'The server that began this sign-in did not answer. Sign in again.' };
    }
  }

  private here(address: URL): { status: number; html: string } {
    return this.hub?.handleCallback(address) ?? { status: 404, html: '' };
  }

  private forgetOld(): void {
    for (const [state, { at }] of this.elsewhere) {
      if (this.now() - at > SIGN_IN_KEEP_MS) {
        this.elsewhere.delete(state);
      }
    }
  }
}
