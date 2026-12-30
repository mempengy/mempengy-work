import type { ContribChannel } from '@mempengy/shared/contrib';
import type { Channel, EventChannel, EventOrigin, IpcEvents, IpcInvoke, WorkspaceTree } from '@mempengy/shared/ipc';
import {
  BINARY_RETURN_CHANNELS,
  decodeRpcValue,
  encodeRpcValue,
  ConnectionLost,
  LATE_ANSWER_HEADER,
  RpcError,
  type BlobArgRef,
  type EventFrame,
  type RpcRequest,
  type RpcReply,
  type WebBootstrap
} from '@mempengy/shared/transport';
import { LateAnswers } from './late-answers';
import type { PengyApi } from '@mempengy/shared/pengy-api';

export interface WebTransportOptions {
  baseUrl?: string;
  token?: string;
  bootstrap?: WebBootstrap;
  reconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  onReconnect?: () => void;
  /** The connection for events was open and was lost. */
  onDisconnect?: () => void;
  onUnauthorized?: () => void;
}

/**
 * Browser/Node implementation of `window.pengy` (`PengyApi`).
 * Uses `POST /api/rpc` for JSON-RPC, `POST /api/rpc/binary` + `PUT /api/blobs` for binary channels,
 * and an exponential-backoff `WebSocket /api/events` for live delta pushes.
 */
export function createWebTransport(
  options: WebTransportOptions = {}
): PengyApi & { close(): void; readonly clientId: string; readonly bootstrap?: WebBootstrap } {
  const origin = typeof window !== 'undefined' && window.location ? window.location.origin : 'http://127.0.0.1:47800';
  const baseUrl = (options.baseUrl ?? origin).replace(/\/+$/, '');
  const token = options.token;
  const baseDelayMs = options.reconnectDelayMs ?? 1000;
  const maxDelayMs = options.maxReconnectDelayMs ?? 15_000;
  const clientId = crypto.randomUUID();
  const lateAnswers = new LateAnswers();
  const listeners = new Map<EventChannel, Set<(payload: unknown, origin: EventOrigin) => void>>();

  let closed = false;
  let hasConnected = false;
  let unauthorizedNotified = false;
  let attempt = 0;
  let socket: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveReady: (() => void) | null = null;
  let readyPromise: Promise<void> = new Promise((resolve) => {
    resolveReady = resolve;
  });

  const baseAuthHeaders = (): Record<string, string> => ({
    'x-pengy-client-id': clientId,
    ...(token ? { authorization: `Bearer ${token}` } : {})
  });

  const jsonHeaders = (): Record<string, string> => ({
    'content-type': 'application/json',
    ...baseAuthHeaders()
  });

  const notifyUnauthorized = () => {
    if (unauthorizedNotified) {
      return;
    }

    unauthorizedNotified = true;
    closed = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    socket?.close();
    options.onUnauthorized?.();
  };

  const connectEvents = () => {
    if (closed) {
      return;
    }

    const wsUrl = new URL('/api/events', baseUrl);
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    wsUrl.searchParams.set('clientId', clientId);
    if (token) {
      wsUrl.searchParams.set('token', token);
    }

    let openedThisAttempt = false;
    const ws = new WebSocket(wsUrl.toString());
    socket = ws;

    ws.onopen = () => {
      openedThisAttempt = true;
      attempt = 0;
      resolveReady?.();
      resolveReady = null;
      if (hasConnected) {
        options.onReconnect?.();
      }

      hasConnected = true;
    };

    ws.onmessage = (event) => {
      try {
        const frame = JSON.parse(String(event.data)) as EventFrame;
        if (frame.channel === 'rpc:answer') {
          const { id, response } = frame.payload as IpcEvents['rpc:answer'];
          lateAnswers.receive(id, response);

          return;
        }

        const set = listeners.get(frame.channel);
        if (!set) {
          return;
        }

        const payload = decodeRpcValue(frame.payload);
        for (const listener of set) {
          listener(payload, { placeId: null });
        }
      } catch {
        // Ignore malformed event frames.
      }
    };

    ws.onclose = () => {
      if (closed) {
        return;
      }

      lateAnswers.lose();
      if (openedThisAttempt) {
        options.onDisconnect?.();
      }

      readyPromise = new Promise((resolve) => {
        resolveReady = resolve;
      });
      if (!openedThisAttempt && options.onUnauthorized) {
        void fetch(`${baseUrl}/api/auth/session`, { method: 'GET', credentials: 'same-origin', headers: baseAuthHeaders() })
          .then((response) => (response.ok ? (response.json() as Promise<{ authenticated?: boolean }>) : null))
          .then((session) => {
            if (session && session.authenticated === false) {
              notifyUnauthorized();
            }
          })
          .catch(() => undefined);
      }

      const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
      attempt++;
      reconnectTimer = setTimeout(connectEvents, delay);
    };
  };

  connectEvents();

  async function uploadBlobArg(bytes: Uint8Array): Promise<BlobArgRef> {
    const response = await fetch(`${baseUrl}/api/blobs`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/octet-stream', ...baseAuthHeaders() },
      body: bytes as unknown as BodyInit
    });

    if (response.status === 401) {
      notifyUnauthorized();
      throw new Error('Unauthorized');
    }

    const data = (await response.json()) as { ok: boolean; blobKey?: string; error?: string; code?: string };
    if (!response.ok || !data.ok || !data.blobKey) {
      throw new RpcError(data.error ?? `Blob upload failed (${response.status})`, data.code);
    }

    return { __pengyBlobKey: data.blobKey };
  }

  async function prepareArgs(args: unknown[]): Promise<unknown[]> {
    return Promise.all(args.map((arg) => (arg instanceof Uint8Array ? uploadBlobArg(arg) : encodeRpcValue(arg))));
  }

  async function rpc(channel: string, args: unknown[]): Promise<unknown> {
    // Ensure the WebSocket clientId is registered on the server before attaching live chat deltas.
    if (channel === 'chat:attach' && socket?.readyState !== WebSocket.OPEN) {
      await Promise.race([readyPromise, new Promise((resolve) => setTimeout(resolve, 2000))]);
    }

    const prepared = await prepareArgs(args);
    const body: RpcRequest = { channel, args: prepared };

    if (BINARY_RETURN_CHANNELS.has(channel)) {
      const response = await fetch(`${baseUrl}/api/rpc/binary`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: jsonHeaders(),
        body: JSON.stringify(body)
      });

      if (response.status === 401) {
        notifyUnauthorized();
        throw new Error('Unauthorized');
      }

      if (response.status === 204) {
        return null;
      }

      if (!response.ok) {
        const errorBody = (await response.json().catch(() => ({ error: `HTTP ${response.status}` }))) as { error?: string; code?: string };
        throw new RpcError(errorBody.error ?? `HTTP ${response.status}`, errorBody.code);
      }

      return new Uint8Array(await response.arrayBuffer());
    }

    // An answer that takes long may come as an event, if there is a connection to bring it.
    const connection = lateAnswers.current;
    const canBeLate = socket?.readyState === WebSocket.OPEN;
    const response = await fetch(`${baseUrl}/api/rpc`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { ...jsonHeaders(), ...(canBeLate ? { [LATE_ANSWER_HEADER]: '1' } : {}) },
      body: JSON.stringify(body)
    }).catch(() => {
      throw new ConnectionLost();
    });

    if (response.status === 401) {
      notifyUnauthorized();
      throw new Error('Unauthorized');
    }

    const reply = (await response.json()) as RpcReply;
    const answer = 'late' in reply ? await lateAnswers.take(reply.late, connection) : reply;
    if (!answer.ok) {
      throw new RpcError(answer.error, answer.code);
    }

    return decodeRpcValue(answer.result);
  }

  return {
    surface: 'web' as const,
    clientId,
    bootstrap: options.bootstrap,
    platform: 'web' as NodeJS.Platform,
    initialLibrary: async () => {
      try {
        return (await rpc('app:library', [])) as { tree: WorkspaceTree; page: ReturnType<IpcInvoke['threads:page']> } | null;
      } catch {
        return null;
      }
    },
    invoke: <Name extends Channel>(channel: Name, ...args: Parameters<IpcInvoke[Name]>) => rpc(channel, args) as Promise<Awaited<ReturnType<IpcInvoke[Name]>>>,
    invokeContrib: (channel: ContribChannel, ...args: unknown[]) =>
      channel.startsWith('contrib:') ? rpc(channel, args) : Promise.reject(new Error(`Not a contrib channel: ${channel}`)),
    on: <Name extends EventChannel>(channel: Name, listener: (payload: IpcEvents[Name], origin: EventOrigin) => void): (() => void) => {
      let set = listeners.get(channel);
      if (!set) {
        set = new Set();
        listeners.set(channel, set);
      }

      set.add(listener as (payload: unknown, origin: EventOrigin) => void);

      return () => {
        set?.delete(listener as (payload: unknown, origin: EventOrigin) => void);
      };
    },
    close: () => {
      closed = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
      }

      socket?.close();
    }
  };
}
