import type { ModelProfile } from './types';

export const open: ModelProfile = {
  id: 'open',
  matchReason: 'from name',
  appliesTo: ({ name }) => /glm|deepseek|kimi|qwen|minimax/i.test(name),
  settings: {}
};
