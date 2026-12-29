import type { MainFeature } from '@mempengy/feature-api/main';
import { visuals } from '@mempengy/shared/features/visuals/shared';
import { visualsData } from './data';
import { ShownStore } from './server/store';
import { showTools } from './server/tools';

/** Pictures and live pages in the chat reply, kept in BlobStore and served on the app's sandboxed page scheme. */
export const visualsMain: MainFeature = {
  manifest: visuals,
  dataHalf: visualsData,
  // Where the loop is in a user's container, what was shown is served from what is kept.
  controlPages(context) {
    const store = new ShownStore(context.dataClient(visualsData.operations));
    context.frames.serve((url) => store.respond(url));
  },
  async setup(context) {
    const core = context.core!;
    const store = new ShownStore(context.dataClient(visualsData.operations));
    let isClosed = false;
    // The frame server cannot be asked to forget a handler, so a closed set-up's answers that it has nothing.
    core.frames.serve((url) => (isClosed ? new Response('Not found', { status: 404 }) : store.respond(url)));

    return {
      tools: () => showTools(store),
      onQuit: () => {
        isClosed = true;
      },
      // A fork or a side chat may still show what the deleted chat showed: its transcript names the item's id.
      onThreadDeleted: () =>
        store.prune(
          (threadId) => !!context.chat(threadId),
          (id) => core.transcripts.mentions(id)
        )
    };
  }
};
