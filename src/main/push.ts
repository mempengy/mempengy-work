import { BrowserWindow, type WebContents } from 'electron';
import type { EventChannel, IpcEvents } from '../shared/ipc';

/** Tells one window. False when it is gone. */
export function push<Channel extends EventChannel>(to: WebContents | undefined, channel: Channel, payload: IpcEvents[Channel]): boolean {
  if (!to || to.isDestroyed()) {
    return false;
  }

  to.send(channel, payload);

  return true;
}

/** Tells every window. */
export function broadcast<Channel extends EventChannel>(channel: Channel, payload: IpcEvents[Channel]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    push(win.webContents, channel, payload);
  }
}
