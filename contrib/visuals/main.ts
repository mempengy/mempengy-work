import type { MainFeature } from '../../src/feature-api/main';
import { visuals } from './shared';
import { showTools } from './server/tools';

/** Pictures and live pages in the chat reply. The shown files are kept and served by the app. */
export const visualsMain: MainFeature = {
  manifest: visuals,
  setup: (context) => ({ tools: () => showTools(context.core!.shown) })
};
