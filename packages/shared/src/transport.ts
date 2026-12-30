import type { EventChannel, IpcEvents } from './ipc';
import type { ModelLend } from './model-lend';
import type { HostCapability } from './places';
import type { AccountIdentity } from './account-identity';

/** Request payload sent to `POST /api/rpc`. */
export interface RpcRequest {
  channel: string;
  args: unknown[];
  /** The key and model a call that makes the cloud use a model runs on: only for a channel whose routing says `usesModel`. */
  lend?: ModelLend;
}

/** Response payload returned from `POST /api/rpc`. */
/** `code` is set when the failure is one the window can act on, such as a save refused for size (`StorageLimitCode`). */
export type RpcResponse = { ok: true; result: unknown } | { ok: false; error: string; code?: string };

/** Sent by a window that can take a call's answer as an event (`rpc:answer`). */
export const LATE_ANSWER_HEADER = 'x-pengy-late-answers';

/** What `POST /api/rpc` replies: the answer, or the ID under which it comes later. */
export type RpcReply = RpcResponse | { ok: true; late: string };

/** What a failed call throws in the window. `code` is the response's, when it has one. */
export class RpcError extends Error {
  override readonly name = 'RpcError';

  constructor(
    message: string,
    readonly code?: string
  ) {
    super(message);
  }
}

/** The server could not be reached, or was lost before it answered: whether it did what it was asked is not known. */
export class ConnectionLost extends RpcError {
  constructor() {
    super('The connection to the server was lost.', 'connection_lost');
  }
}

/** Push event frame sent over `WebSocket /api/events`. */
export interface EventFrame<Channel extends EventChannel = EventChannel> {
  channel: Channel;
  payload: IpcEvents[Channel];
}

/** Host identity summary exposed to web clients in bootstrap and session responses. */
export interface WebHostInfo {
  name: string;
  mode: 'server' | 'hub';
  auth: 'token' | 'oauth' | 'hub';
}

/** Bootstrap payload served by `GET /api/bootstrap` for web clients. */
export interface WebBootstrap {
  surface: 'web';
  platform: string;
  authenticated: boolean;
  displayName?: string;
  account?: AccountIdentity;
  host: WebHostInfo;
  capabilities: HostCapability[];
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

/** Inline binary marker for nested `Uint8Array` values inside JSON-RPC payloads (e.g. `files:read`). */
export interface BinaryValueRef {
  __pengyBytes: string;
}

/** Marker preserving `undefined` RPC arguments across `JSON.stringify` (which otherwise turns array holes into `null`). */
export interface UndefinedValueRef {
  __pengyUndefined: true;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }

  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }

  return btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(encoded, 'base64');

    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  const binary = atob(encoded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }

  return out;
}

/** Recursively encodes `undefined` and nested `Uint8Array` values for JSON-RPC transport. */
export function encodeRpcValue(value: unknown): unknown {
  if (value === undefined) {
    return { __pengyUndefined: true } satisfies UndefinedValueRef;
  }

  if (value instanceof Uint8Array) {
    return { __pengyBytes: bytesToBase64(value) } satisfies BinaryValueRef;
  }

  if (Array.isArray(value)) {
    return value.map(encodeRpcValue);
  }

  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) {
        out[key] = encodeRpcValue(item);
      }
    }

    return out;
  }

  return value;
}

/** Recursively decodes `{ __pengyUndefined }` and `{ __pengyBytes }` markers back into JS values. */
export function decodeRpcValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(decodeRpcValue);
  }

  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 1) {
      const candidate = value as Partial<BinaryValueRef & UndefinedValueRef>;
      if (candidate.__pengyUndefined === true) {
        return undefined;
      }

      if (typeof candidate.__pengyBytes === 'string') {
        return base64ToBytes(candidate.__pengyBytes);
      }
    }

    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = decodeRpcValue(item);
    }

    return out;
  }

  return value;
}

/** Well-known host discovery response (`GET /.well-known/mempengy`). */
export interface HostDiscovery {
  oauth?: { authorizeUrl: string; tokenUrl: string; clientId: string; scope?: string };
  name: string;
  mode: 'server' | 'hub';
  /** `hub`: the server lists its sign-in methods in `authenticators`. */
  auth: 'token' | 'oauth' | 'hub';
  /** The sign-in methods of a Hub. A credentials method lists the fields to show; the form is posted to the Hub over HTTPS. */
  authenticators?: { id: string; displayName: string; kind: 'redirect' | 'credentials'; fields?: { name: string; label: string; secret?: boolean }[] }[];
  version: string;
  capabilities: HostCapability[];
}
