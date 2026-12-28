import type { MainFeature } from '@mempengy/feature-api/main';
import { visuals } from '@mempengy/shared/features/visuals/shared';
import { migrations } from './server/migrations';
import { ShownStore, type VisualsDatabase } from './server/store';
import { showTools } from './server/tools';

/** Pictures and live pages in the chat reply, kept in BlobStore and served on the app's sandboxed page scheme. */
export const visualsMain: MainFeature = {
  manifest: visuals,
  async setup(context) {
    const core = context.core!;
    const db = await context.database<VisualsDatabase>(migrations);
    const store = new ShownStore(db, context.blobs);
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
