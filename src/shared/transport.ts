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

/** Bootstrap payload served by `GET /api/bootstrap` for web clients. */
export interface WebBootstrap {
  surface: 'web';
  platform: string;
  capabilities: string[];
  appVersion: string;
}

/** Channels that carry large binary payloads and should stream over `/api/blobs/*` instead of JSON-RPC. */
export const BINARY_CHANNELS = new Set<string>(['artifacts:getBytes', 'artifacts:saveBytes', 'artifacts:exportDocx', 'artifacts:exportPdf']);

/** Well-known host discovery response (`GET /.well-known/mempengy`). */
export interface HostDiscovery {
  name: string;
  mode: 'server' | 'hub';
  auth: 'token' | 'oauth';
  version: string;
  capabilities: string[];
}
