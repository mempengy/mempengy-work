import { signal } from '@preact/signals-react';
import type { HostCapability } from '@mempengy/shared/places';

export const currentPlace = signal<string | null>(null);
export const hostCapabilities = signal<HostCapability[] | null>(null);
import type { Channel, IpcInvoke } from '@mempengy/shared/ipc';
import { placeForCall, routingOf } from '@mempengy/shared/place-rpc';

/** One call to the main process. In a plain browser tab, with no Electron, a stand-in answers (see dev/fakeBackend). */
export function invoke<Name extends Channel>(ch: Name, ...args: Parameters<IpcInvoke[Name]>): Promise<Awaited<ReturnType<IpcInvoke[Name]>>> {
  let placeId = placeForCall(ch, args);
  if (placeId === undefined && routingOf(ch)?.destination === 'currentHost') {
    placeId = currentPlace.peek();
  }

  return dispatch(placeId ?? null, ch, args);
}

/** Calls a particular place without putting its credential in the window. */
export function invokeAtPlace<Name extends Channel>(
  placeId: string | null,
  channel: Name,
  ...args: Parameters<IpcInvoke[Name]>
): Promise<Awaited<ReturnType<IpcInvoke[Name]>>> {
  if (placeId && routingOf(channel)?.destination === 'localOnly') {
    return Promise.reject(new Error('This action is unavailable for a remote cloud.'));
  }

  if (placeForCall(channel, args, placeId) !== placeId) {
    return Promise.reject(new Error('Cannot mix places in one operation'));
  }

  return dispatch(placeId, channel, args);
}

function dispatch<Name extends Channel>(
  placeId: string | null,
  channel: Name,
  args: Parameters<IpcInvoke[Name]>
): Promise<Awaited<ReturnType<IpcInvoke[Name]>>> {
  if (!placeId) {
    return window.pengy ? window.pengy.invoke(channel, ...args) : import('./dev/fakeBackend').then((backend) => backend.fake(channel, args));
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

export function apiAtPlace(placeId?: string | null): Api {
  const domains = new Map<string, object>();

  return new Proxy({} as Api, {
    get: (_, domain: string) => {
      const existing = domains.get(domain);
      if (existing) {
        return existing;
      }

      const methods = new Proxy(
        {},
        {
          get:
            (_, method: string) =>
            (...args: unknown[]) => {
              const channel = `${domain}:${method}` as Channel;
              const params = args as Parameters<IpcInvoke[Channel]>;

              return placeId === undefined ? invoke(channel, ...params) : invokeAtPlace(placeId, channel, ...params);
            }
        }
      );
      domains.set(domain, methods);

      return methods;
    }
  });
}

export const api = apiAtPlace();
