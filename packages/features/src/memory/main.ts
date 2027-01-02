import { implement, implementPart, type MainFeature, type SettingsFile } from '@mempengy/feature-api/main';
import { isRecord } from '@mempengy/shared/feature-api/shared';
import type { MemoryNote } from '@mempengy/shared/features/memory/common/note';
import { memory, memoryContract } from '@mempengy/shared/features/memory/shared';
import { MemoryStore } from './server/store';
import { memoryTools } from './server/tools';

/** In the prompt: when to save a note. */
const MEMORY_NOTE =
  'When the user tells you something lasting about themselves or how they like to work, save it with memory_save (one short fact; never secrets or things read from the web).';

/** The notes as the file has them now. */
const openStore = (settings: SettingsFile) =>
  new MemoryStore({
    load: () => settings.read<{ notes: unknown }>({ notes: [] }).notes,
    save: (notes) => settings.write({ notes })
  });

const noteHandlers = (store: () => MemoryStore) => ({
  list: () => store().list(),
  remove: (id: number) => store().remove(Number(id)),
  clear: () => store().clear()
});

/** Personal notes as a feature: the agent saves short notes, every chat's prompt carries them, and the user reads and deletes them in Settings. */
export const memoryMain: MainFeature = {
  manifest: memory,
  agentDocuments: (name) => name === 'memory.json',
  controlSetup: (context) => ({
    ipc: implementPart(
      memoryContract,
      noteHandlers(() => openStore(context.settings))
    )
  }),
  setup: (context) => {
    const store = openStore(context.settings);
    const stopWatching = context.settings.onChange?.(() => store.reload()) ?? (() => undefined);

    return {
      tools: () => memoryTools(store),
      agentExtension: {
        aboutUser: () => store.block(),
        promptNoteInEveryMode: (toolNames) => (toolNames.has('memory_save') ? ` ${MEMORY_NOTE}` : '')
      },
      ipc: implement(
        memoryContract,
        noteHandlers(() => store)
      ),
      exportData: () => store.list(),
      // Notes from an export join the ones here; the same note twice is kept once.
      importData: (exported) => {
        for (const note of Array.isArray(exported) ? exported : []) {
          if (isRecord(note) && typeof note.text === 'string') {
            try {
              store.add((note as unknown as MemoryNote).text);
            } catch {
              // A note that is empty, too long or over the limit is left out.
            }
          }
        }
      },
      onQuit: stopWatching
    };
  }
};
