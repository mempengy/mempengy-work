import type { MainFeature } from '../../src/feature-api/main';
import { visuals } from './shared';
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
    core.frames.serve((url) => store.respond(url));

    return {
      tools: () => showTools(store),
      // A fork or a side chat may still show what the deleted chat showed: its transcript names the item's id.
      onThreadDeleted: () =>
        store.prune(
          (threadId) => !!context.chat(threadId),
          (id) => core.transcripts.mentions(id)
        )
    };
  }
};
