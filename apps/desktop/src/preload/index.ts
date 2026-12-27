import { contextBridge, ipcRenderer } from 'electron';
import type { ContribChannel } from '@mempengy/shared/contrib';
import type { Channel, EventChannel, EventOrigin, IpcEvents, IpcInvoke, WorkspaceTree } from '@mempengy/shared/ipc';
import type { PengyApi } from '@mempengy/shared/pengy-api';
import { eventRouting } from '@mempengy/shared/ipc/event-routing';

type Result<Name extends Channel> = Promise<Awaited<ReturnType<IpcInvoke[Name]>>>;

// Only initialLibrary may run before the agent and the regular IPC handlers are ready.
const ready = ipcRenderer.invoke('app:ready');

const api: PengyApi = {
  surface: 'electron',
  platform: process.platform,
  initialLibrary: (): Promise<{ tree: WorkspaceTree; page: ReturnType<IpcInvoke['threads:page']> } | null> => ipcRenderer.invoke('app:library'),
  /** Typed request/response call: invoke('settings:get') etc. */
  invoke: <Name extends Channel>(channel: Name, ...args: Parameters<IpcInvoke[Name]>): Result<Name> => ready.then(() => ipcRenderer.invoke(channel, ...args)),
  /** A `contrib/` feature's channel. Its types come from the feature's contract (see `contribClient`). */
  invokeContrib: (channel: ContribChannel, ...args: unknown[]): Promise<unknown> =>
    ready.then(() => (channel.startsWith('contrib:') ? ipcRenderer.invoke(channel, ...args) : Promise.reject(new Error(`Not a contrib channel: ${channel}`)))),
  /** Listens for what main sends unasked. Returns an unsubscribe function. */
  on: <Name extends EventChannel>(channel: Name, cb: (payload: IpcEvents[Name], origin: EventOrigin) => void): (() => void) => {
    const handler = (_: unknown, payload: IpcEvents[Name]) => cb(payload, { placeId: null });
    const remoteHandler = (_: unknown, frame: IpcEvents['places:event']) => {
      if (frame.channel === channel && eventRouting[channel].relayFromCloud) {
        cb(frame.payload as IpcEvents[Name], { placeId: frame.placeId });
      }
    };

    ipcRenderer.on(channel, handler);
    ipcRenderer.on('places:event', remoteHandler);

    return () => {
      ipcRenderer.removeListener(channel, handler);
      ipcRenderer.removeListener('places:event', remoteHandler);
    };
  }
};

contextBridge.exposeInMainWorld('pengy', api);

export type { PengyApi };
