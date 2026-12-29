/** A window call as a process without Electron takes it. */
export type Call = (senderId: string, ...args: unknown[]) => unknown;

/** A handler as `ipcMain` calls it, taken as a `Call`. */
export const asCall =
  (handler: (event: unknown, ...args: unknown[]) => unknown): Call =>
  (senderId, ...args) =>
    handler({ sender: senderId }, ...args);

export const asCalls = (handlers: object): Record<string, Call> =>
  Object.fromEntries(Object.entries(handlers).map(([channel, handler]) => [channel, asCall(handler as (event: unknown, ...args: unknown[]) => unknown)]));
