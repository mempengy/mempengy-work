/** What the app remembers about the user between chats: the agent saves short notes, and the user reads and deletes them in Settings. */
import { defineContract, type ContribTool, type FeatureManifest } from '../../feature-api/contract';
import type { MemoryNote } from './common/note';

/** What the Memory page in Settings asks of the notes. */
export interface MemoryApi {
  list: () => MemoryNote[];
  remove: (id: number) => MemoryNote[];
  clear: () => MemoryNote[];
}

export const memoryContract = defineContract<MemoryApi, Record<string, never>>('memory', {
  placement: {
    list: 'control',
    remove: 'control',
    clear: 'control'
  }
});

export const memory: FeatureManifest = {
  id: 'memory',
  ipc: memoryContract,
  // The notes join every chat's prompt through the agent extension.
  capabilities: ['agent-extension'],
  tools: {
    // Saving a note asks; forgetting one never did.
    memory_save: { effect: 'persist', limits: { repeat: 'free' } } satisfies ContribTool,
    memory_forget: { effect: 'internal', limits: { repeat: 'free' } } satisfies ContribTool
  }
};
