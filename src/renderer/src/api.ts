import { signal } from '@preact/signals';

export const currentPlace = signal<string | null>(null);
export const hostCapabilities = signal<string[] | null>(null);
export const managingPlace = signal<string | null>(null);
export const isManagingPlugins = signal(false);
import type { Channel, IpcInvoke } from '../../shared/ipc';
import { placeForCall } from '../../shared/place-rpc';

/** One call to the main process. In a plain browser tab, with no Electron, a stand-in answers (see dev/fakeBackend). */
export function invoke<Name extends Channel>(ch: Name, ...args: Parameters<IpcInvoke[Name]>): Promise<Awaited<ReturnType<IpcInvoke[Name]>>> {
  const domain = ch.split(':')[0];
  const isExtension = ['mcp', 'skills', 'plugins'].includes(domain);
  let placeId = placeForCall(ch, args);
  if (isExtension && isManagingPlugins.peek()) {
    placeId = managingPlace.peek();
  } else if (!placeId && ['settings', 'providers', 'instructions', 'profile', 'usage', 'mcp', 'skills', 'plugins'].includes(domain)) {
    placeId = currentPlace.peek();
  }

  if (placeId && window.pengy) {
    return window.pengy.invoke('places:invoke', placeId, ch, args) as Promise<Awaited<ReturnType<IpcInvoke[Name]>>>;
  }

  return window.pengy ? window.pengy.invoke(ch, ...args) : import('./dev/fakeBackend').then((backend) => backend.fake(ch, args));
}

/** Calls a particular place without putting its credential in the window. */
export function invokeAtPlace<Name extends Channel>(
  placeId: string | null,
  channel: Name,
  ...args: Parameters<IpcInvoke[Name]>
): Promise<Awaited<ReturnType<IpcInvoke[Name]>>> {
  if (!placeId) {
    return window.pengy ? window.pengy.invoke(channel, ...args) : invoke(channel, ...args);
  }

  if (!window.pengy) {
    return Promise.reject(new Error('Cloud connection is unavailable'));
  }

  return window.pengy.invoke('places:invoke', placeId, channel, args) as Promise<Awaited<ReturnType<IpcInvoke[Name]>>>;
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
