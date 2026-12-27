import type { ModelProfile } from './types';

export const base: ModelProfile = {
  id: 'base',
  matchReason: 'not recognized',
  appliesTo: () => true,
  settings: {}
};
