// The stores of the call being answered, for what is set up once for a user and lives longer than a call.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ControlContext } from '../../contrib-host/types';

export type FeatureStores = Pick<NonNullable<ControlContext['core']>, 'threads' | 'artifacts'>;

export class CallStores {
  private readonly current = new AsyncLocalStorage<FeatureStores>();

  run<Result>(stores: FeatureStores, work: () => Result): Result {
    return this.current.run(stores, work);
  }

  get(): FeatureStores {
    const stores = this.current.getStore();
    if (!stores) {
      throw new Error('No call is being answered.');
    }

    return stores;
  }
}
