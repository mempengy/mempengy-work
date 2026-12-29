// The app's own data as its callers reach it: the operations through the process's connector, anything else of an implementation (what
// only the side with the data calls, such as joining the other servers) directly.
import { currentOwnerId } from '../ownership';
import { connectData } from './feature-connection';
import { createLoopbackNotices } from './loopback';
import { CORE_OPERATIONS } from './operations';
import type { ChatNotices } from './types';
import type { OperationTable } from './operation-table';

/** The same families, each with its operations connected. Returns what it was given when the process connects directly. */
export function connectCoreData<Families extends object>(implementation: Families): Families {
  const connected = connectData(CORE_OPERATIONS as unknown as OperationTable<Families>, implementation, currentOwnerId);
  if (connected === implementation) {
    return implementation;
  }

  return Object.fromEntries(
    Object.entries(implementation).map(([name, family]) => [name, reachedThrough(family as object, (connected as Record<string, object>)[name])])
  ) as Families;
}

function reachedThrough(family: object, operations: object): object {
  const notices = 'subscribe' in family ? createLoopbackNotices(family as ChatNotices) : undefined;

  return new Proxy(family, {
    get(target, property) {
      if (property === 'subscribe' && notices) {
        return notices.subscribe;
      }

      const source = Object.hasOwn(operations, property) ? operations : target;
      const value: unknown = Reflect.get(source, property);

      return typeof value === 'function' ? value.bind(source) : value;
    }
  });
}
