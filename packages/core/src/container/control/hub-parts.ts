// What the hub is given: a container's socket, a window's call, and the rest of the server.
import type { ModelLend } from '@mempengy/shared/model-lend';
import type { LentModel } from '../../chat-lends';
import type { Cluster } from '../../cluster';
import type { ComputeProvisioner } from '../../provisioning/types';
import type { ContainerLeases, ServerAddress } from './leases';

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
  /** Which model a lend is for, where the call is passed on without its key. */
  lentModel?: LentModel;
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
