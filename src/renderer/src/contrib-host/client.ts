import { effect, signal, type Signal } from '@preact/signals';
import { placeForCall } from '../../../shared/place-rpc';
import { currentPlace } from '../api';
import { settingsPlace } from '../state/settings-scope';
import { guarded } from '../state/notice';
import { CONTRIB_EVENT, channelOf, type ContribEvent, type Contract } from '../../../shared/contrib';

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

/** Listens for one of the contract's events. Returns an unsubscribe function. */
export function onContribEvent<Api, Events, Name extends keyof Events & string>(
  contract: Contract<Api, Events>,
  name: Name,
  cb: (payload: Events[Name]) => void
): () => void {
  const listen = (e: ContribEvent) => {
    if (e.feature === contract.id && e.name === name) {
      cb(e.payload as Events[Name]);
    }
  };

  const off = window.pengy?.on(CONTRIB_EVENT, listen);
  const offRemote = window.pengy?.on('places:event', (frame) => {
    if (frame.channel === CONTRIB_EVENT) {
      listen(frame.payload as ContribEvent);
    }
  });

  return () => {
    off?.();
    offRemote?.();
  };
}
