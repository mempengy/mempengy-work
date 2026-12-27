import type { ModelProfile } from './types';

export const claudeSmall: ModelProfile = {
  id: 'claude-small',
  matchReason: 'from name',
  appliesTo: ({ name }) => /claude.*haiku/i.test(name),
  settings: {}
};
