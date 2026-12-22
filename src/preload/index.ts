import { contextBridge, ipcRenderer } from 'electron';
import type { ContribChannel } from '../shared/contrib';
import type { Channel, EventChannel, IpcEvents, IpcInvoke } from '../shared/ipc';

type Result<Name extends Channel> = Promise<Awaited<ReturnType<IpcInvoke[Name]>>>;

// Main answers once its handlers exist; until then every request waits, so the page can load while main is still starting.
const ready = ipcRenderer.invoke('app:ready');

const api = {
  platform: process.platform,
  /** Typed request/response call: invoke('settings:get') etc. */
  invoke: <Name extends Channel>(channel: Name, ...args: Parameters<IpcInvoke[Name]>): Result<Name> => ready.then(() => ipcRenderer.invoke(channel, ...args)),
  /** A `contrib/` feature's channel. Its types come from the feature's contract (see `contribClient`). */
  invokeContrib: (channel: ContribChannel, ...args: unknown[]): Promise<unknown> =>
    ready.then(() => (channel.startsWith('contrib:') ? ipcRenderer.invoke(channel, ...args) : Promise.reject(new Error(`Not a contrib channel: ${channel}`)))),
  /** Listens for what main sends unasked. Returns an unsubscribe function. */
  on: <Name extends EventChannel>(channel: Name, cb: (payload: IpcEvents[Name]) => void): (() => void) => {
    const handler = (_: unknown, payload: IpcEvents[Name]) => cb(payload);
    ipcRenderer.on(channel, handler);

    return () => void ipcRenderer.removeListener(channel, handler);
  }
};

contextBridge.exposeInMainWorld('pengy', api);

export type PengyApi = typeof api;
