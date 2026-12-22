import { BrowserWindow, type WebContents } from 'electron';
import type { EventChannel, IpcEvents } from '../shared/ipc';

/** Tells one window. False when it is gone. */
export function push<K extends EventChannel>(to: WebContents | undefined, channel: K, payload: IpcEvents[K]): boolean {
  if (!to || to.isDestroyed()) {
    return false;
  }

  to.send(channel, payload);

  return true;
}

/** Tells every window. */
export function broadcast<K extends EventChannel>(channel: K, payload: IpcEvents[K]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    push(win.webContents, channel, payload);
  }
}
