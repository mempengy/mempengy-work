import { effect, signal, type Signal } from '@preact/signals-react';
import type { EventOrigin } from '@mempengy/shared/ipc';
import { placeForCall, routingOf } from '@mempengy/shared/place-rpc';
import { currentPlace } from '../api';
import { settingsPlace } from '../state/settings-scope';
import { guarded } from '../state/notice';
import { CONTRIB_EVENT, channelOf, type ContribEvent, type Contract } from '@mempengy/shared/contrib';

type Client<Api> = {
  [Method in keyof Api]: Api[Method] extends (...args: infer Params) => infer Result ? (...args: Params) => Promise<Awaited<Result>> : never;
};

type Preview = Record<string, unknown> | undefined;
let previewOf: (feature: string) => Preview = () => undefined;

/** Says where a feature's stand-in for the main process is found. The registry does: this file cannot ask it, since the features it lists import this one. */
export const setPreviews = (find: (feature: string) => Preview) => void (previewOf = find);

/** Stands in for the main process in a plain browser tab. */
async function preview(feature: string, method: string, args: unknown[]) {
  return (previewOf(feature)?.[method] as ((...params: unknown[]) => unknown) | undefined)?.(...args);
}

function invokeFeature<Api, Events>(contract: Contract<Api, Events>, method: string, args: unknown[], destination: string | null) {
  if (!window.pengy) {
    return preview(contract.id, method, args);
  }

  const channel = channelOf(contract.id, method);
  if (routingOf(channel)?.destination === 'localOnly') {
    return window.pengy.invokeContrib(channel, ...args);
  }

  const place = placeForCall(channel, args, destination);
  if (!place) {
    return window.pengy.invokeContrib(channel, ...args);
  }

  return window.pengy.invoke('places:invoke', place, channel, args);
}

/** Keep each host's feature settings independent, including when the dialog is managing a second host. */
export function featureSettings<Value>(defaults: Value, load: (placeId: string | null) => Promise<Value>) {
  const states = new Map<string | null, { value: Signal<Value>; revision: number }>();

  function stateFor(placeId: string | null) {
    let state = states.get(placeId);
    if (!state) {
      state = { value: signal(defaults), revision: 0 };
      states.set(placeId, state);
    }

    return state;
  }

  async function update(placeId: string | null, pending: Promise<Value>) {
    const state = stateFor(placeId);
    const revision = ++state.revision;
    const result = await pending;
    if (revision === state.revision) {
      state.value.value = result;
    }
  }

  function start() {
    return effect(() => {
      const places = new Set([currentPlace.value, settingsPlace.value]);
      for (const placeId of places) {
        if (placeId !== undefined) {
          void guarded(update(placeId, load(placeId)));
        }
      }
    });
  }

  return { start, update, read: (placeId = currentPlace.value) => stateFor(placeId).value.value };
}

/** The window's side of a contract: `contribClient(contract).method(...)`. */
export function contribClient<Api, Events>(contract: Contract<Api, Events>, placeId?: string | null): Client<Api> {
  return new Proxy(
    {},
    {
      get:
        (_t, method: string) =>
        (...args: unknown[]) =>
          invokeFeature(contract, method, args, placeId === undefined ? currentPlace.peek() : placeId)
    }
  ) as Client<Api>;
}

/**
 * Always invokes the feature's handler on the local Electron main process, even when arguments carry a scoped cloud chat ID
 * (e.g. opening a local Desktop browser tab for a cloud chat).
 */
export function localContribClient<Api, Events>(contract: Contract<Api, Events>): Client<Api> {
  return new Proxy(
    {},
    {
      get:
        (_t, method: string) =>
        (...args: unknown[]) => {
          if (!window.pengy) {
            return preview(contract.id, method, args);
          }

          return window.pengy.invokeContrib(channelOf(contract.id, method), ...args);
        }
    }
  ) as Client<Api>;
}

/** Listens for one of the contract's events. Returns an unsubscribe function. */
export function onContribEvent<Api, Events, Name extends keyof Events & string>(
  contract: Contract<Api, Events>,
  name: Name,
  cb: (payload: Events[Name], origin: EventOrigin) => void,
  placeId?: string | null
): () => void {
  // With a host named, a panel showing it ignores what other hosts send; without one it hears them all, and the origin says which.
  const off = window.pengy?.on(CONTRIB_EVENT, (e: ContribEvent, origin) => {
    if (e.feature === contract.id && e.name === name && (placeId === undefined || origin.placeId === placeId)) {
      cb(e.payload as Events[Name], origin);
    }
  });

  return () => off?.();
}
