import { implement, implementPart, type FeatureContext, type MainFeature } from '@mempengy/feature-api/main';
import { theme } from '@mempengy/shared/feature-api/shared';
import { scratchpad, scratchpadContract } from '@mempengy/shared/features/scratchpad/shared';
import { KEPT_PREFIX, ScratchpadStore } from './store';
import { scratchpadTools } from './tools';

/** What a window does with the notes, over wherever they are kept. */
function noteHandlers(context: Pick<FeatureContext, 'settings' | 'chat' | 'resourceIdOf'>, store: ScratchpadStore) {
  const ownerOf = (threadId: string) => {
    if (!context.chat(threadId)) {
      throw new Error('No such chat.');
    }

    return context.resourceIdOf(threadId);
  };

  return {
    isEnabled: () => context.settings.read({ enabled: false }).enabled,
    setEnabled: (on: boolean) => context.settings.write({ enabled: !!on }),
    read: (threadId: string) => store.read(ownerOf(threadId)),
    write: (threadId: string, text: string) => store.writeByUser(ownerOf(threadId), String(text))
  };
}

export const scratchpadMain: MainFeature = {
  manifest: scratchpad,
  agentDocuments: (name) => name.startsWith(KEPT_PREFIX),
  controlSetup: (context) => ({
    ipc: implementPart(scratchpadContract, noteHandlers(context, new ScratchpadStore(() => 'scratchpad', context.files)))
  }),
  setup(context) {
    const store = context.keptFiles ? new ScratchpadStore(() => 'scratchpad', context.keptFiles) : new ScratchpadStore(context.dataDir);
    const isEnabled = () => context.settings.read({ enabled: false }).enabled;
    const handlers = noteHandlers(context, store);

    return {
      tools: () => (isEnabled() ? scratchpadTools(store, context) : []),
      hooks: {
        // Only the chat that owns the note is told: a chat that shares it must not use up the news.
        notes: (threadId) =>
          isEnabled() && context.resourceIdOf(threadId) === threadId && store.takeUserEdit(threadId)
            ? [`[${theme.brand.appName}] The user edited the scratchpad. Load the "scratchpad" tool group and read it if it matters.`]
            : []
      },
      ipc: implement(scratchpadContract, {
        ...handlers,
        setEnabled: (on) => {
          handlers.setEnabled(on);
          context.invalidateAgents();
        }
      }),
      onThreadDeleted: store.remove,
      onThreadForked: (from, to) => store.copy(from, to)
    };
  }
};
