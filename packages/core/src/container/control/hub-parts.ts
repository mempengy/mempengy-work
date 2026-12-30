// What the hub is given: a container's socket, a window's call, and the rest of the server.
import type { ModelLend } from '@mempengy/shared/model-lend';
import type { LentModel } from '../../chat-lends';
import type { Cluster } from '../../cluster';
import type { ComputeProvisioner } from '../../provisioning/types';
import type { CallTokens } from './call-tokens';
import type { ContainerIdentity, ContainerLeases, ServerAddress } from './leases';

/** A WebSocket, as much of it as the hub uses. */
export interface ContainerSocket {
  /** 1 when open, as for any WebSocket. */
  readonly readyState?: number;
  send(text: string): void;
  close(): void;
  on(event: 'message', listener: (message: Buffer | string) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface WindowCall {
  /** A key lent with this call, which the server took only over a connection that keeps it private. It leaves this server encrypted. */
  lend?: ModelLend;
  /** The chat it was lent to, for a call that can use it. */
  lentChatId?: string;
  /** Which model a lend is for, where the call is passed on without its key. */
  lentModel?: LentModel;
  /** For the container that is live, or none: it is not worth starting one for, or passing on to the one that takes its place. */
  isForLiveOnly?: boolean;
  /** Fails with `UndeliveredCall` when it cannot be sent at once. */
  isSentNow?: boolean;
  /** Does no harm when done twice, so that the user's next container may be sent it although the one before it was. */
  isRepeatable?: boolean;
  /** Told each time the call has to wait for a container. */
  onWait?: () => void;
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
  /** How long a call waits for a container to be ready, or to take the place of one that was lost before the call reached it. */
  readyTimeoutMs?: number;
  /** How long a window's call may take before it is given up and cancelled. */
  callTimeoutMs?: number;
  stopGraceMs?: number;
  /** How often the server a call was passed on from looks whether the container is still where it was. */
  holderCheckMs?: number;
  now?: () => number;
  /** Sees each event of a container on its way to the windows, and returns what they are sent. */
  onEvent?: (identity: ContainerIdentity, channel: string, payload: unknown) => unknown;
  /** Makes what goes with a call for the container to carry. */
  callTokens?: CallTokens;
}
