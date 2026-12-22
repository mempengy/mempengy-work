import type { ModelProfile } from './types';

export const local: ModelProfile = {
  id: 'local',
  matchReason: 'local provider or small window',
  appliesTo: ({ provider, contextWindow }) => provider === 'ollama' || contextWindow <= 32_000,
  settings: {}
};
