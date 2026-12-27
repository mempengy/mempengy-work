// The executor channel over a WebSocket. Compute dials out; control accepts. Nothing here knows about operations.
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket from 'ws';
import type { Agent } from 'node:http';
import type { Link } from './link';
import type { ComputeRuntime } from './server';

/** A WebSocket, as a link. The same adapter serves both ends. */
export function linkOfSocket(socket: WebSocket): Link {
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

export interface DialOptions {
  /** `wss://hub.example.com/api/compute`. */
  url: string;
  /** The runtime credential: it identifies this runtime and authorizes this channel and nothing else. */
  credential: string;
  /** Through an HTTP proxy, when the network needs one. */
  agent?: Agent;
  /** How often to ping so NAT and proxy idle timers keep the connection, in ms. */
  pingMs?: number;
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
        const ping = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.ping();
          }
        }, options.pingMs ?? 25_000);
        ping.unref?.();
        socket.once('close', () => clearInterval(ping));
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
