import { signal } from '@preact/signals-react';
import type { TunnelInfo } from '@mempengy/shared/ipc';
import { api } from './api';

export const activeTunnels = signal<TunnelInfo[]>([]);

let isSubscribed = false;

/** Subscribes once to Desktop main-process tunnel updates and loads any already-open tunnels. */
export function ensureTunnelsLoaded(): void {
  if (isSubscribed || !window.pengy) {
    return;
  }

  isSubscribed = true;
  window.pengy.on('tunnels:changed', (tunnels) => {
    activeTunnels.value = tunnels;
  });
  void api.tunnels
    .list()
    .then((tunnels) => {
      activeTunnels.value = tunnels;
    })
    .catch(() => undefined);
}

export function tunnelFor(threadId: string, remotePort: number): TunnelInfo | undefined {
  return activeTunnels.value.find((tunnel) => tunnel.threadId === threadId && tunnel.remotePort === remotePort);
}

export async function openTunnel(threadId: string, remotePort: number, shouldOpenBrowser = true): Promise<TunnelInfo> {
  ensureTunnelsLoaded();
  const tunnel = await api.tunnels.open(threadId, remotePort, shouldOpenBrowser);
  const others = activeTunnels.peek().filter((entry) => !(entry.threadId === tunnel.threadId && entry.remotePort === tunnel.remotePort));
  activeTunnels.value = [...others, tunnel];

  return tunnel;
}

export function closeTunnel(threadId: string, remotePort: number): void {
  void api.tunnels.close(threadId, remotePort).catch(() => undefined);
}
