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
