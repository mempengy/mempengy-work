// Desktop-side WebSocket client for `/api/client-bridge`: advertises user-opted local capabilities
// and executes reverse RPC calls from the user's cloud container against local feature handlers.
import WebSocket from 'ws';
import { encodePlaceId } from '@mempengy/shared/place-id';
import type { DesktopClientBridgeHandler } from '../contrib-host/types';
import { describeError } from '../data/errors';
import { decodeValue, encodeValue } from '../data/wire';
import type { BridgeClientFrame, BridgeServerFrame } from '../container/protocol';

const INITIAL_RECONNECT_MS = 500;
const MAX_RECONNECT_MS = 15_000;
const KEEP_ALIVE_MS = 25_000;

export interface RegisteredBridgeFeature {
  feature: string;
  bridge: DesktopClientBridgeHandler;
}

export interface RemoteClientBridgeParts {
  placeId: string;
  openSocket: () => WebSocket;
  handlers: () => readonly RegisteredBridgeFeature[];
  optedCapabilities: () => readonly string[];
  optedThreadCapabilities: () => Readonly<Record<string, readonly string[]>>;
}

export class RemoteClientBridge {
  private socket?: WebSocket;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private keepAliveTimer?: ReturnType<typeof setInterval>;
  private attempts = 0;
  private isClosed = false;
  private readonly inFlight = new Map<string, AbortController>();

  constructor(private readonly parts: RemoteClientBridgeParts) {}

  start(): void {
    if (this.isClosed || this.socket) {
      return;
    }

    let socket: WebSocket;
    try {
      socket = this.parts.openSocket();
    } catch {
      this.scheduleReconnect();

      return;
    }

    this.socket = socket;
    socket.once('open', () => {
      if (this.socket !== socket || this.isClosed) {
        socket.close();

        return;
      }

      this.attempts = 0;
      this.sendRegister();
      this.keepAliveTimer = setInterval(() => {
        if (this.socket === socket && socket.readyState === WebSocket.OPEN) {
          socket.ping();
        }
      }, KEEP_ALIVE_MS);
      this.keepAliveTimer.unref?.();
    });

    socket.on('message', (raw) => {
      let frame: BridgeServerFrame;
      try {
        frame = JSON.parse(String(raw)) as BridgeServerFrame;
      } catch {
        return;
      }

      if (frame.type === 'cancel') {
        this.inFlight.get(frame.id)?.abort();

        return;
      }

      if (frame.type === 'call') {
        void this.handleCall(socket, frame);
      }
    });

    socket.once('unexpected-response', (_request, response) => {
      console.warn(`[client-bridge] Cloud ${this.parts.placeId} rejected /api/client-bridge with HTTP ${response.statusCode ?? 'unknown'}.`);
      response.resume();
      socket.terminate();
    });
    socket.once('error', (error) => {
      console.warn(`[client-bridge] Connection error for ${this.parts.placeId}: ${error.message}`);
    });
    socket.once('close', (code) => {
      if (this.socket !== socket) {
        return;
      }

      if (this.keepAliveTimer) {
        clearInterval(this.keepAliveTimer);
        this.keepAliveTimer = undefined;
      }

      this.socket = undefined;
      for (const controller of this.inFlight.values()) {
        controller.abort();
      }

      this.inFlight.clear();
      if (!this.isClosed && code !== 1008) {
        this.scheduleReconnect();
      }
    });
  }

  /** Re-advertises global and per-thread capabilities whenever the user toggles a setting. */
  syncCapabilities(): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.sendRegister();
    }
  }

  close(): void {
    this.isClosed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }

    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = undefined;
    }

    for (const controller of this.inFlight.values()) {
      controller.abort();
    }

    this.inFlight.clear();
    this.socket?.close();
    this.socket = undefined;
  }

  private scheduleReconnect(): void {
    if (this.isClosed || this.reconnectTimer) {
      return;
    }

    const delay = this.attempts === 0 ? INITIAL_RECONNECT_MS : Math.min(MAX_RECONNECT_MS, 1000 * 2 ** (this.attempts - 1));
    this.attempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.start();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private sendRegister(): void {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      return;
    }

    const opted = new Set(this.parts.optedCapabilities());
    const availableHandlers = this.parts.handlers().filter(({ bridge }) => opted.has(bridge.capability) && bridge.isAvailable?.() !== false);

    const capabilities = [
      ...new Set(
        availableHandlers.filter(({ bridge }) => !bridge.isPerThread).flatMap(({ bridge }) => [bridge.capability, ...(bridge.extraCapabilities?.() ?? [])])
      )
    ];
    const perThreadAllowed = new Set(availableHandlers.filter(({ bridge }) => bridge.isPerThread).map(({ bridge }) => bridge.capability));

    const threadCapabilities: Record<string, string[]> = {};
    for (const [rawThreadId, caps] of Object.entries(this.parts.optedThreadCapabilities())) {
      const active = caps.filter((capability) => perThreadAllowed.has(capability));
      if (active.length) {
        threadCapabilities[rawThreadId] = active;
      }
    }

    const frame: BridgeClientFrame = { type: 'register', capabilities, threadCapabilities };
    console.log(`[client-bridge] Registered with ${this.parts.placeId}: [${capabilities.join(', ')}]`);
    this.socket.send(JSON.stringify(frame));
  }

  private async handleCall(socket: WebSocket, frame: Extract<BridgeServerFrame, { type: 'call' }>): Promise<void> {
    const controller = new AbortController();
    this.inFlight.set(frame.id, controller);
    try {
      const entry = this.parts.handlers().find((candidate) => candidate.feature === frame.feature);
      if (!entry) {
        throw new Error(`Desktop does not provide bridge feature "${frame.feature}".`);
      }

      const { bridge } = entry;
      const opted = new Set(this.parts.optedCapabilities());
      if (!opted.has(bridge.capability) || bridge.isAvailable?.() === false) {
        throw new Error(`"${bridge.capability}" is not enabled for this cloud on Desktop.`);
      }

      if (bridge.isPerThread) {
        const threadCaps = this.parts.optedThreadCapabilities()[frame.threadId] ?? [];
        if (!threadCaps.includes(bridge.capability)) {
          throw new Error(`"${bridge.capability}" is not enabled for this chat on Desktop.`);
        }
      }

      const handler = bridge.handlers[frame.method];
      if (!handler) {
        throw new Error(`Desktop does not handle "${frame.feature}:${frame.method}".`);
      }

      const scopedThreadId = encodePlaceId({ placeId: this.parts.placeId, id: frame.threadId });
      const decodedArgs = frame.args.map(decodeValue);
      const result = await handler({ scopedThreadId, signal: controller.signal }, ...decodedArgs);
      if (socket.readyState === WebSocket.OPEN) {
        const answer: BridgeClientFrame = {
          type: 'answer',
          id: frame.id,
          isOk: true,
          ...(result === undefined ? {} : { value: encodeValue(result) })
        };
        socket.send(JSON.stringify(answer));
      }
    } catch (error) {
      if (socket.readyState === WebSocket.OPEN) {
        const answer: BridgeClientFrame = {
          type: 'answer',
          id: frame.id,
          isOk: false,
          error: describeError(error)
        };
        socket.send(JSON.stringify(answer));
      }
    } finally {
      this.inFlight.delete(frame.id);
    }
  }
}
