import { createRequire } from 'node:module';
import type { EventChannel, IpcEvents } from '../shared/ipc';
import type { EventHub } from './platform/types';

let activeHub: EventHub | null = null;

/** Attaches a transport-agnostic EventHub (used by headless `mempengy-server`). */
export function setEventHub(hub: EventHub | null): void {
  activeHub = hub;
}

export function getEventHub(): EventHub | null {
  return activeHub;
}

type ElectronWebContents = { isDestroyed(): boolean; send(channel: string, payload: unknown): void };

/** Tells one window or client. False when it is gone. */
export function push<Channel extends EventChannel>(to: ElectronWebContents | string | undefined, channel: Channel, payload: IpcEvents[Channel]): boolean {
  if (!to) {
    return false;
  }

  if (typeof to === 'string') {
    return activeHub ? activeHub.push(to, channel, payload) : false;
  }

  if (to.isDestroyed()) {
    return false;
  }

  to.send(channel, payload);

  return true;
}

/** Tells every window or connected WebSocket client. */
export function broadcast<Channel extends EventChannel>(channel: Channel, payload: IpcEvents[Channel]): void {
  if (activeHub) {
    activeHub.broadcast(channel, payload);

    return;
  }

  try {
    const req = createRequire(import.meta.url);
    const { BrowserWindow } = req('electron') as { BrowserWindow: { getAllWindows(): { webContents: ElectronWebContents }[] } };
    for (const win of BrowserWindow.getAllWindows()) {
      push(win.webContents, channel, payload);
    }
  } catch {
    // No Electron runtime and no EventHub attached (e.g. unit tests).
  }
}
