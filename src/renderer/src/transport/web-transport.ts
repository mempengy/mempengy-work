import type { ContribChannel } from '../../../shared/contrib';
import type { Channel, EventChannel, IpcEvents, IpcInvoke } from '../../../shared/ipc';
import type { EventFrame, RpcRequest, RpcResponse } from '../../../shared/transport';
import type { PengyApi } from '../../../preload';

export interface WebTransportOptions {
  baseUrl?: string;
  token?: string;
  reconnectDelayMs?: number;
}

/**
 * Browser implementation of `window.pengy` (`PengyApi`).
 * Uses `POST /api/rpc` for request/response calls and an auto-reconnecting `WebSocket /api/events` for delta pushes.
 */
export function createWebTransport(options: WebTransportOptions = {}): PengyApi & { close(): void } {
  const baseUrl = (options.baseUrl ?? window.location.origin).replace(/\/+$/, '');
  const token = options.token;
  const reconnectDelayMs = options.reconnectDelayMs ?? 1500;
  const clientId = crypto.randomUUID();
  const listeners = new Map<EventChannel, Set<(payload: unknown) => void>>();

  let closed = false;
  let socket: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const authHeaders = (): Record<string, string> => ({
    'content-type': 'application/json',
    'x-pengy-client-id': clientId,
    ...(token ? { authorization: `Bearer ${token}` } : {})
  });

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

    const ws = new WebSocket(wsUrl.toString());
    socket = ws;

    ws.onmessage = (event) => {
      try {
        const frame = JSON.parse(String(event.data)) as EventFrame;
        const set = listeners.get(frame.channel);
        if (!set) {
          return;
        }

        for (const listener of set) {
          listener(frame.payload);
        }
      } catch {
        // Ignore malformed event frames.
      }
    };

    ws.onclose = () => {
      if (closed) {
        return;
      }

      reconnectTimer = setTimeout(connectEvents, reconnectDelayMs);
    };
  };

  connectEvents();

  async function rpc(channel: string, args: unknown[]): Promise<unknown> {
    const body: RpcRequest = { channel, args };
    const response = await fetch(`${baseUrl}/api/rpc`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(body)
    });

    const data = (await response.json()) as RpcResponse;
    if (!data.ok) {
      throw new Error(data.error);
    }

    return data.result;
  }

  return {
    platform: 'web' as NodeJS.Platform,
    initialLibrary: async () => null,
    invoke: <Name extends Channel>(channel: Name, ...args: Parameters<IpcInvoke[Name]>) =>
      rpc(channel, args) as Promise<Awaited<ReturnType<IpcInvoke[Name]>>>,
    invokeContrib: (channel: ContribChannel, ...args: unknown[]) =>
      channel.startsWith('contrib:') ? rpc(channel, args) : Promise.reject(new Error(`Not a contrib channel: ${channel}`)),
    on: <Name extends EventChannel>(channel: Name, listener: (payload: IpcEvents[Name]) => void): (() => void) => {
      let set = listeners.get(channel);
      if (!set) {
        set = new Set();
        listeners.set(channel, set);
      }

      set.add(listener as (payload: unknown) => void);

      return () => {
        set?.delete(listener as (payload: unknown) => void);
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
