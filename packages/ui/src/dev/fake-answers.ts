import type { Channel, IpcInvoke } from '@mempengy/shared/ipc';

/** What the stand-in backend replies, by channel. */
export type Answers = {
  [Name in Channel]?: (...args: Parameters<IpcInvoke[Name]>) => ReturnType<IpcInvoke[Name]> | Promise<ReturnType<IpcInvoke[Name]>>;
};
