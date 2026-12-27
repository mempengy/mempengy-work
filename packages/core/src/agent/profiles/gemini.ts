import type { ModelProfile } from './types';

export const gemini: ModelProfile = {
  id: 'gemini',
  matchReason: 'from name',
  appliesTo: ({ name }) => /gemini/i.test(name),
  settings: {}
};
