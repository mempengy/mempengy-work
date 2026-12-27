import type { ModelProfile } from './types';

export const claude: ModelProfile = {
  id: 'claude',
  matchReason: 'from name',
  appliesTo: ({ name }) => /claude/i.test(name) && !/haiku/i.test(name),
  settings: {}
};
