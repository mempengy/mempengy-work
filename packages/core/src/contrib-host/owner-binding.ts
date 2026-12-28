/** Makes what a host gives a feature, and what it takes from one, run as the host's owner. */
import type { AppEvents, EventBus } from '../event-bus';
import type { FirstPartyFeature } from '../first-party';
import { currentAudience, runAsOwner } from '../ownership';
import type { BlobStore } from '../storage';
import type { FeatureContext } from './types';

/** Runs work as the host's owner. */
export type RunAsHostOwner = <Result>(work: () => Result) => Result;

/** The same function, run as the host's owner whoever or nothing is calling. */
export const boundTo =
  <Args extends unknown[], Result>(run: RunAsHostOwner, call: (...args: Args) => Result): ((...args: Args) => Result) =>
  (...args) =>
    run(() => call(...args));

/** The same object, with each of its methods run as the host's owner. */
export function withBoundMethods<Part extends object>(run: RunAsHostOwner, part: Part): Part {
  return new Proxy(part, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);

      return typeof value === 'function' ? (...args: unknown[]) => run(() => value.apply(target, args) as unknown) : value;
    }
  });
}

/** Keys that last until the app quits, for a host made without a secret store. A host is one user's, so these are theirs. */
export function secretsInMemory(): FeatureContext['secrets'] {
  const keys = new Map<string, string>();

  return {
    get: (name) => keys.get(name),
    has: (name) => keys.has(name),
    set: (name, value) => {
      keys.set(name, value.trim());
    },
    remove: (name) => {
      keys.delete(name);
    }
  };
}

/** The owner's keys, from a store taken once, when the host is made. */
export function secretsOfOwner(run: RunAsHostOwner, id: string, open: (feature: string) => FeatureContext['secrets']): FeatureContext['secrets'] {
  const secrets = run(() => open(id));

  return {
    get: boundTo(run, (name: string) => secrets.get(name)),
    has: boundTo(run, (name: string) => secrets.has(name)),
    set: boundTo(run, (name: string, value: string) => secrets.set(name, value)),
    remove: boundTo(run, (name: string) => secrets.remove(name))
  };
}

/** A blob store that stores and reads as the owner, also from a timer or a listener with nobody behind it. */
export function blobsOfOwner(run: RunAsHostOwner, store: BlobStore): BlobStore {
  return {
    put: boundTo(run, (...args: Parameters<BlobStore['put']>) => store.put(...args)),
    get: boundTo(run, (key: string) => store.get(key)),
    stream: boundTo(run, (key: string) => store.stream(key)),
    meta: boundTo(run, (key: string) => store.meta(key)),
    delete: boundTo(run, (key: string) => store.delete(key)),
    size: boundTo(run, () => store.size()),
    clear: boundTo(run, () => store.clear()),
    scope: (namespace) => blobsOfOwner(run, store.scope(namespace))
  };
}

/** The bus as a feature hears it: its listeners run as the owner, and are not told of another user's chat. */
function busOfOwner(run: RunAsHostOwner, ownerId: string, bus: EventBus): EventBus {
  const on: EventBus['on'] = <Name extends keyof AppEvents>(name: Name, listener: (event: AppEvents[Name]) => void) =>
    bus.on(name, (event) => {
      const acting = currentAudience();
      if (!acting || acting.ownerId === ownerId) {
        run(() => listener(event));
      }
    });

  return { on, emit: bus.emit.bind(bus) } as unknown as EventBus;
}

type Parts = Omit<FirstPartyFeature, 'id'>;

function bindPart(run: RunAsHostOwner, ownerId: string, name: string, part: unknown): unknown {
  // The core only listens to `changed`: there is nothing of the feature's to run.
  if (part === undefined || name === 'changed') {
    return part;
  }

  if (name === 'listen') {
    const listen = part as NonNullable<Parts['listen']>;

    return (bus: EventBus) => run(() => listen(busOfOwner(run, ownerId, bus)));
  }

  if (typeof part === 'function') {
    return boundTo(run, part as (...args: unknown[]) => unknown);
  }

  return withBoundMethods(run, part as object);
}

/** A feature's parts that the core calls directly, each made to run as the owner. */
export function boundParts(ownerId: string, parts: Parts): Parts {
  const run: RunAsHostOwner = (work) => runAsOwner(ownerId, work);

  return Object.fromEntries(Object.entries(parts).map(([name, part]) => [name, bindPart(run, ownerId, name, part)])) as Parts;
}
