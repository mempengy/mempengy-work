import type { EventChannel, IpcEvents } from '@mempengy/shared/ipc';
import { tryElectron } from './ipc/electron-ui';
import type { EventHub } from './platform/types';

// oxlint-disable-next-line user-scopes/no-module-state -- the process's one event hub; who hears an event is decided for each event.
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

  const electron = tryElectron();
  if (!electron) {
    return;
  }

  for (const win of electron.BrowserWindow.getAllWindows()) {
    push(win.webContents, channel, payload);
  }
}
