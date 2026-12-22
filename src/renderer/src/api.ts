import type { Channel, IpcInvoke } from '../../shared/ipc';

/** One call to the main process. In a plain browser tab, with no Electron, a stand-in answers (see dev/fakeBackend). */
export function invoke<K extends Channel>(ch: K, ...args: Parameters<IpcInvoke[K]>): Promise<Awaited<ReturnType<IpcInvoke[K]>>> {
  return window.pengy ? window.pengy.invoke(ch, ...args) : import('./dev/fakeBackend').then((m) => m.fake(ch, args));
}

type Domain<K> = K extends `${infer D}:${string}` ? D : never;
type Method<K, D extends string> = K extends `${D}:${infer M}` ? M : never;
type Call<F> = F extends (...a: infer A) => infer R ? (...a: A) => Promise<Awaited<R>> : never;

/** The main process as plain calls grouped by area: `api.threads.list()` is the channel `threads:list`. Typed from the IPC contract, so a wrong name or argument does not compile. */
export type Api = { [D in Domain<Channel>]: { [M in Method<Channel, D>]: Call<IpcInvoke[`${D}:${M}` & Channel]> } };

export const api = new Proxy({} as Api, {
  get: (_, domain: string) =>
    new Proxy(
      {},
      {
        get:
          (_t, method: string) =>
          (...args: unknown[]) =>
            (invoke as (ch: string, ...a: unknown[]) => Promise<unknown>)(`${domain}:${method}`, ...args)
      }
    )
});
