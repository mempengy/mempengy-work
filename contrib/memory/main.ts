import type { MainFeature } from '../../src/feature-api/main';
import { memory } from './shared';
import { memoryTools } from './server/tools';

/** In the prompt: when to save a note. */
const MEMORY_NOTE =
  'When the user tells you something lasting about themselves or how they like to work, save it with memory_save (one short fact; never secrets or things read from the web).';

/** Personal notes as a feature. The notes' store, and the block that puts them in the prompt, are the app's. */
export const memoryMain: MainFeature = {
  manifest: memory,
  setup: (context) => ({
    tools: () => memoryTools(context.core!.memory),
    agentExtension: {
      promptNoteInEveryMode: (toolNames) => (toolNames.has('memory_save') ? ` ${MEMORY_NOTE}` : '')
    }
  })
};
