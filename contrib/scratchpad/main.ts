import { implement, type MainFeature } from '../../src/main/contrib-host/types';
import { theme } from '../../src/themes/active';
import { scratchpad, scratchpadContract } from './shared';
import { ScratchpadStore } from './store';
import { scratchpadTools } from './tools';

export const scratchpadMain: MainFeature = {
  manifest: scratchpad,
  setup(context) {
    const store = new ScratchpadStore(context.dataDir);
    const isEnabled = () => context.settings.read({ enabled: false }).enabled;
    const ownerOf = (threadId: string) => {
      if (!context.chat(threadId)) {
        throw new Error('No such chat.');
      }

      return context.resourceIdOf(threadId);
    };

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
        isEnabled,
        setEnabled: (on) => {
          context.settings.write({ enabled: !!on });
          context.invalidateAgents();
        },
        read: (threadId) => store.read(ownerOf(threadId)),
        write: (threadId, text) => store.writeByUser(ownerOf(threadId), String(text))
      }),
      onThreadDeleted: store.remove,
      onThreadForked: (from, to) => store.copy(from, to)
    };
  }
};
