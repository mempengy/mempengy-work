import type { Handlers } from './types';

/** Legacy joined-compute channels, retained as stubs for Desktop contract completeness. */
export const computeHandlers = () =>
  ({
    'compute:list': () => [],
    'compute:join': () => {
      throw new Error('Joined computers are no longer supported.');
    },
    'compute:folders': () => null,
    'compute:clone': () => {
      throw new Error('Joined computers are no longer supported.');
    },
    'compute:remove': () => false
  }) satisfies Partial<Handlers>;
