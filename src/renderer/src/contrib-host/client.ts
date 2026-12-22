import { CONTRIB_EVENT, channelOf, type ContribEvent, type Contract } from '../../../shared/contrib';
import { previewOf } from './registry';

type Client<Api> = {
  [Method in keyof Api]: Api[Method] extends (...args: infer Params) => infer Result ? (...args: Params) => Promise<Awaited<Result>> : never;
};

/** Stands in for the main process in a plain browser tab. */
async function preview(feature: string, method: string, args: unknown[]) {
  return (previewOf(feature)?.[method] as ((...params: unknown[]) => unknown) | undefined)?.(...args);
}

/** The window's side of a contract: `contribClient(contract).method(...)`. */
export function contribClient<Api, Events>(contract: Contract<Api, Events>): Client<Api> {
  return new Proxy(
    {},
    {
      get:
        (_t, method: string) =>
        (...args: unknown[]) =>
          window.pengy ? window.pengy.invokeContrib(channelOf(contract.id, method), ...args) : preview(contract.id, method, args)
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

  return () => void off?.();
}
