import type { ModelProfile } from './types';

export const gpt: ModelProfile = {
  id: 'gpt',
  matchReason: 'from name',
  appliesTo: ({ name }) => /^(gpt-5|o[134](-|$))|codex/i.test(name),
  settings: {}
};
