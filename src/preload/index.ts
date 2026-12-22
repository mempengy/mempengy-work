import { contextBridge, ipcRenderer } from 'electron';
import type { ContribChannel } from '../shared/contrib';
import type { Channel, EventChannel, IpcEvents, IpcInvoke } from '../shared/ipc';

type Result<K extends Channel> = Promise<Awaited<ReturnType<IpcInvoke[K]>>>;

// Main answers once its handlers exist; until then every request waits, so the page can load while main is still starting.
const ready = ipcRenderer.invoke('app:ready');

const api = {
  platform: process.platform,
  /** Typed request/response call: invoke('settings:get') etc. */
  invoke: <K extends Channel>(channel: K, ...args: Parameters<IpcInvoke[K]>): Result<K> => ready.then(() => ipcRenderer.invoke(channel, ...args)),
  /** A `contrib/` feature's channel. Its types come from the feature's contract (see `contribClient`). */
  invokeContrib: (channel: ContribChannel, ...args: unknown[]): Promise<unknown> =>
    ready.then(() => (channel.startsWith('contrib:') ? ipcRenderer.invoke(channel, ...args) : Promise.reject(new Error(`Not a contrib channel: ${channel}`)))),
  /** Listens for what main sends unasked. Returns an unsubscribe function. */
  on: <K extends EventChannel>(channel: K, cb: (payload: IpcEvents[K]) => void): (() => void) => {
    const h = (_: unknown, payload: IpcEvents[K]) => cb(payload);
    ipcRenderer.on(channel, h);

    return () => void ipcRenderer.removeListener(channel, h);
  }
};

contextBridge.exposeInMainWorld('pengy', api);

export type PengyApi = typeof api;
