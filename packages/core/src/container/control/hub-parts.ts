// What the hub is given: a container's socket, a window's call, and the rest of the server.
import type { ModelLend } from '@mempengy/shared/model-lend';
import type { LentModel } from '../../chat-lends';
import type { Cluster } from '../../cluster';
import type { ComputeProvisioner, ProvisionStart } from '../../provisioning/types';
import type { CallTokens } from './call-tokens';
import type { ContainerLeases, ServerAddress } from './leases';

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

/** Per-user provisioning context resolved before starting a user's container (identity, mounts, workspace root, profile). */
export type ContainerStartContext = Pick<ProvisionStart, 'identity' | 'locations' | 'workspaceRoot' | 'profile' | 'username'>;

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
  /** Makes what goes with a call for the container to carry. */
  callTokens?: CallTokens;
  /** Human-readable identifier (username, email, or subject) exposed in the container's environment. */
  usernameOf?: (ownerId: string) => string | undefined;
  /** Resolves per-user identity, mounted locations, workspace root, and profile for container provisioning. */
  startContextOf?: (ownerId: string) => Promise<ContainerStartContext> | ContainerStartContext;
  /** Forwards a reverse RPC call from a container to the user's connected Desktop client. */
  clientBridgeCall?: (
    ownerId: string,
    request: { id: string; feature: string; method: string; threadId: string; args: unknown[] }
  ) => Promise<{ isOk: true; value?: unknown } | { isOk: false; error: { name: string; message: string; details?: Record<string, unknown> } }>;
  /** Cancels an in-flight reverse RPC call on the user's connected Desktop client. */
  clientBridgeCancel?: (ownerId: string, callId: string) => void;
}
