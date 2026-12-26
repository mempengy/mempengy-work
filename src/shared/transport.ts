import type { EventChannel, IpcEvents } from './ipc';

/** Request payload sent to `POST /api/rpc`. */
export interface RpcRequest {
  channel: string;
  args: unknown[];
}

/** Response payload returned from `POST /api/rpc`. */
export type RpcResponse = { ok: true; result: unknown } | { ok: false; error: string };

/** Push event frame sent over `WebSocket /api/events`. */
export interface EventFrame<Channel extends EventChannel = EventChannel> {
  channel: Channel;
  payload: IpcEvents[Channel];
}

/** Host identity summary exposed to web clients in bootstrap and session responses. */
export interface WebHostInfo {
  name: string;
  mode: 'server' | 'hub';
  auth: 'token' | 'oauth';
}

/** Bootstrap payload served by `GET /api/bootstrap` for web clients. */
export interface WebBootstrap {
  surface: 'web';
  platform: string;
  authenticated: boolean;
  host: WebHostInfo;
  capabilities: string[];
  appVersion: string;
}

/** Channels that return `Uint8Array | null` and stream via `POST /api/rpc/binary` instead of JSON-RPC. */
export const BINARY_RETURN_CHANNELS = new Set<string>(['artifacts:getBytes', 'artifacts:exportDocx', 'artifacts:exportPdf', 'artifacts:blank']);

/** Channels that carry large binary payloads (uploads or downloads). */
export const BINARY_CHANNELS = new Set<string>([...BINARY_RETURN_CHANNELS, 'artifacts:saveBytes', 'attachments:add']);

/** Placeholder substituted for `Uint8Array` RPC arguments uploaded via `PUT /api/blobs`. */
export interface BlobArgRef {
  __pengyBlobKey: string;
}

export function isBlobArgRef(value: unknown): value is BlobArgRef {
  return typeof value === 'object' && value !== null && typeof (value as BlobArgRef).__pengyBlobKey === 'string';
}

/** Well-known host discovery response (`GET /.well-known/mempengy`). */
export interface HostDiscovery {
  name: string;
  mode: 'server' | 'hub';
  auth: 'token' | 'oauth';
  version: string;
  capabilities: string[];
}
