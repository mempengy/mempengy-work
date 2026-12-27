import type { ContribChannel } from './contrib';
import type { Channel, EventChannel, EventOrigin, IpcEvents, IpcInvoke, WorkspaceTree } from './ipc';

type Result<Name extends Channel> = Promise<Awaited<ReturnType<IpcInvoke[Name]>>>;

/** The five-method bridge the window uses to reach the main process or a server: `window.pengy`. */
export interface PengyApi {
  surface: 'electron' | 'web';
  platform: string;
  initialLibrary: () => Promise<{ tree: WorkspaceTree; page: ReturnType<IpcInvoke['threads:page']> } | null>;
  /** Typed request/response call: invoke('settings:get') etc. */
  invoke: <Name extends Channel>(channel: Name, ...args: Parameters<IpcInvoke[Name]>) => Result<Name>;
  /** A `contrib/` feature's channel. Its types come from the feature's contract (see `contribClient`). */
  invokeContrib: (channel: ContribChannel, ...args: unknown[]) => Promise<unknown>;
  /** Listens for what main sends unasked. Returns an unsubscribe function. */
  on: <Name extends EventChannel>(channel: Name, callback: (payload: IpcEvents[Name], origin: EventOrigin) => void) => () => void;
}
