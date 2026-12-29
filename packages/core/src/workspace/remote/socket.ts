// The executor channel over a WebSocket. Compute dials out; control accepts. Nothing here knows about operations.
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket from 'ws';
import type { Agent } from 'node:http';
import type { Link } from './link';
import type { ComputeRuntime } from './server';

/** A WebSocket, as a link. The same adapter serves both ends. */
export function linkOfSocket(socket: WebSocket): Link {
  // A frame that is broken or too large. The socket closes itself; unheard, the error would end the process.
  socket.on('error', (error) => console.warn('[compute] A connection failed:', error.message));

  return {
    send: (text) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(text);
      }
    },
    onMessage: (listener) => void socket.on('message', (message) => listener(message.toString())),
    onClose: (listener) => void socket.once('close', listener),
    close: () => socket.close()
  };
}

/**
 * Pings the other end, and closes the connection when nothing has come back for `silenceMs`. A connection can die without either side being
 * told (a cable pulled, a laptop asleep, a NAT forgetting it): without this, requests would wait on it until a real timeout. Both ends use
 * it, so each finds out on its own and the reconnect and grace-window rules take over.
 */
export function keepAlive(socket: WebSocket, { pingMs = 25_000, silenceMs = 70_000 }: { pingMs?: number; silenceMs?: number } = {}): void {
  let lastHeardAt = Date.now();
  const heard = () => {
    lastHeardAt = Date.now();
  };

  socket.on('pong', heard);
  socket.on('message', heard);
  const timer = setInterval(() => {
    if (Date.now() - lastHeardAt >= silenceMs) {
      socket.terminate();

      return;
    }

    if (socket.readyState === WebSocket.OPEN) {
      socket.ping();
    }
  }, pingMs);
  timer.unref?.();
  socket.once('close', () => clearInterval(timer));
}

export interface DialOptions {
  /** `wss://hub.example.com/api/compute`. */
  url: string;
  /** The runtime credential: it identifies this runtime and authorizes this channel and nothing else. */
  credential: string;
  /** Through an HTTP proxy, when the network needs one. */
  agent?: Agent;
  /** How often to ping so NAT and proxy idle timers keep the connection, in ms. */
  pingMs?: number;
  /** How long to hear nothing from the other end before the connection is taken as dead and closed, in ms. */
  silenceMs?: number;
  /** Called with a plain-words reason when control turns the runtime away; compute then stops trying. */
  onRefused?: (reason: string) => void;
  onStatus?: (status: 'connected' | 'disconnected') => void;
}

const BACKOFF_MS = [500, 1000, 2000, 5000, 10_000, 30_000];

/**
 * Keeps compute connected to control: dials, serves, and dials again with growing waits when the connection drops. What compute was
 * running carries on across the gap, so a reconnect inside its grace window finds the work still going.
 */
export function dialControl(runtime: ComputeRuntime, options: DialOptions): { stop: () => void } {
  let isStopped = false;
  let current: WebSocket | null = null;

  const loop = async () => {
    let attempts = 0;
    while (!isStopped) {
      let isRefused = false;
      const socket = new WebSocket(options.url, { headers: { authorization: `Bearer ${options.credential}` }, agent: options.agent, handshakeTimeout: 10_000 });
      current = socket;
      const closed = new Promise<void>((resolve) => {
        socket.once('close', () => resolve());
        socket.once('error', () => resolve());
      });
      socket.once('open', () => {
        attempts = 0;
        options.onStatus?.('connected');
        runtime.attach(linkOfSocket(socket), (reason) => {
          isRefused = true;
          options.onRefused?.(reason);
          isStopped = true;
        });
        keepAlive(socket, options);
      });
      // An answer that is not an upgrade (401 for a bad credential, 403) is not worth retrying quickly.
      socket.once('unexpected-response', (_request, response) => {
        response.resume();
        socket.terminate();
      });

      await closed;
      options.onStatus?.('disconnected');
      if (isStopped || isRefused) {
        return;
      }

      await sleep(BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length - 1)]);
      attempts += 1;
    }
  };

  void loop();

  return {
    stop: () => {
      isStopped = true;
      current?.close();
    }
  };
}
