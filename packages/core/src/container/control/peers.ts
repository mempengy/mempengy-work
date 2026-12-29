// What the control-plane servers on one database tell each other through `Cluster`, so that it does not matter which of them a window or
// a container is connected to. A server's `serverId` in its leases is its cluster node ID. With no cluster there is one server.
import { randomUUID } from 'node:crypto';
import type { OAuthCallbackHub } from '../../agent/mcp-auth';
import type { Cluster } from '../../cluster';
import { reviveError } from '../../data/errors';
import { encodeFailure } from '../../data/dispatcher';
import { decodeMessage, decodeValue, encodeMessage, encodeValue, type DataResponse } from '../../data/wire';
import type { WindowCall } from './hub';

const CALL = 'container:call';
const CANCEL = 'container:cancel';
const SIGN_IN = 'container:signIn';
const EVENT_NOTICE = 'container:event';
const SIGN_IN_NOTICE = 'container:signInStarted';
/** Longer than a connector waits for the person to come back from signing in. */
const SIGN_IN_KEEP_MS = 10 * 60_000;

export type SendToWindows = (ownerId: string, senderId: string | null, channel: string, payload: unknown) => void;

/** `sendToWindows` of every server: each sends to the windows connected to it. */
export function windowsEverywhere(sendHere: SendToWindows, cluster: Cluster | undefined): SendToWindows {
  if (!cluster) {
    return sendHere;
  }

  cluster.onNotice(EVENT_NOTICE, (body) => {
    const { ownerId, senderId, channel, payload } = body as { ownerId: string; senderId: string | null; channel: string; payload: unknown };
    sendHere(ownerId, senderId, channel, decodeValue(payload));
  });

  return (ownerId, senderId, channel, payload) => {
    sendHere(ownerId, senderId, channel, payload);
    cluster.publishNotice(EVENT_NOTICE, { ownerId, senderId, channel, payload: encodeValue(payload) });
  };
}

/** Takes the window calls other servers pass here, where the user's container is, and the cancelling of them. */
export function serveForwardedCalls(cluster: Cluster, call: (request: WindowCall) => Promise<unknown>): void {
  const running = new Map<string, AbortController>();
  const keyOf = (ownerId: string, id: unknown) => JSON.stringify([ownerId, id]);

  cluster.serve(
    async (method, args, ownerId) => {
      if (method === CANCEL) {
        running.get(keyOf(ownerId, args[0]))?.abort();

        return null;
      }

      const [id, senderId, channel, sent] = args as [string, string, string, unknown[]];
      const controller = new AbortController();
      running.set(keyOf(ownerId, id), controller);
      try {
        const value = await call({ ownerId, senderId, channel, args: sent.map(decodeValue), signal: controller.signal });

        return encodeMessage({ isOk: true, value });
      } catch (error) {
        return encodeFailure(error);
      } finally {
        running.delete(keyOf(ownerId, id));
      }
    },
    (method) => method === CALL || method === CANCEL
  );
}

/** Passes a window call to the server that holds the user's container. The key lent with a call does not go along. */
export async function forwardCall(
  cluster: Cluster,
  serverId: string,
  { ownerId, senderId, channel, args, signal }: WindowCall,
  timeoutMs: number
): Promise<unknown> {
  const id = randomUUID();
  const cancel = () => void cluster.call(serverId, CANCEL, [id], ownerId).catch((error: unknown) => console.warn('[containers] Could not cancel:', error));
  const answered = cluster.call(serverId, CALL, [id, senderId, channel, args.map(encodeValue)], ownerId, timeoutMs);
  // Sent after the call, on the same channel, so it cannot arrive first.
  if (signal?.aborted) {
    cancel();
  } else {
    signal?.addEventListener('abort', cancel, { once: true });
  }

  try {
    const response = decodeMessage((await answered) as string) as DataResponse;
    if (!response.isOk) {
      throw reviveError(response.error);
    }

    return response.value;
  } finally {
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

    return (await this.cluster.call(holder.serverId, SIGN_IN, [address.href], holder.ownerId)) as { status: number; html: string };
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
