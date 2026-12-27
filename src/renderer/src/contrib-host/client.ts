import { effect } from '@preact/signals';
import { placeForCall } from '../../../shared/place-rpc';
import { currentPlace } from '../api';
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

function invokeFeature<Api, Events>(contract: Contract<Api, Events>, method: string, args: unknown[]) {
  if (!window.pengy) {
    return preview(contract.id, method, args);
  }

  const channel = channelOf(contract.id, method);
  const place = placeForCall(channel, args, currentPlace.peek());
  if (!place) {
    return window.pengy.invokeContrib(channel, ...args);
  }

  return window.pengy.invoke('places:invoke', place, channel, args);
}

/** Reload feature state on each host change, invalidating earlier requests even across A → B → A. */
export function onPlaceChange(load: (isCurrent: () => boolean) => Promise<void>) {
  return effect(() => {
    const place = currentPlace.value;
    let isActive = true;
    void load(() => isActive && currentPlace.peek() === place);

    return () => {
      isActive = false;
    };
  });
}

/** The window's side of a contract: `contribClient(contract).method(...)`. */
export function contribClient<Api, Events>(contract: Contract<Api, Events>): Client<Api> {
  return new Proxy(
    {},
    {
      get:
        (_t, method: string) =>
        (...args: unknown[]) =>
          invokeFeature(contract, method, args)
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
