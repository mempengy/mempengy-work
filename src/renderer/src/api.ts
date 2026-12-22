import type { Channel, IpcInvoke } from '../../shared/ipc';

/** One call to the main process. In a plain browser tab, with no Electron, a stand-in answers (see dev/fakeBackend). */
export function invoke<Name extends Channel>(ch: Name, ...args: Parameters<IpcInvoke[Name]>): Promise<Awaited<ReturnType<IpcInvoke[Name]>>> {
  return window.pengy ? window.pengy.invoke(ch, ...args) : import('./dev/fakeBackend').then((backend) => backend.fake(ch, args));
}

type Domain<Name> = Name extends `${infer Prefix}:${string}` ? Prefix : never;
type Method<Name, Prefix extends string> = Name extends `${Prefix}:${infer Suffix}` ? Suffix : never;
type Call<Handler> = Handler extends (...params: infer Params) => infer Result ? (...params: Params) => Promise<Awaited<Result>> : never;

/** The main process as plain calls grouped by area: `api.threads.list()` is the channel `threads:list`. Typed from the IPC contract, so a wrong name or argument does not compile. */
export type Api = { [Prefix in Domain<Channel>]: { [Suffix in Method<Channel, Prefix>]: Call<IpcInvoke[`${Prefix}:${Suffix}` & Channel]> } };

export const api = new Proxy({} as Api, {
  get: (_, domain: string) =>
    new Proxy(
      {},
      {
        get:
          (_t, method: string) =>
          (...args: unknown[]) =>
            (invoke as (ch: string, ...params: unknown[]) => Promise<unknown>)(`${domain}:${method}`, ...args)
      }
    )
});
