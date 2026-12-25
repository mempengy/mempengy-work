/** What the app remembers about the user between chats: the agent saves short notes, and the user reads and deletes them in Settings. */
import type { ContribTool, FeatureManifest } from '../../src/feature-api/contract';

export const memory: FeatureManifest = {
  id: 'memory',
  // The notes are kept by the app, which also shows them in Settings, exports and imports them.
  capabilities: ['core-stores', 'agent-extension'],
  tools: {
    // Saving a note asks; forgetting one never did.
    memory_save: { effect: 'persist', limits: { repeat: 'free' } } satisfies ContribTool,
    memory_forget: { effect: 'internal', limits: { repeat: 'free' } } satisfies ContribTool
  }
};
