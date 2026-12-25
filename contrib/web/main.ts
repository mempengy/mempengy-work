import type { MainFeature } from '../../src/feature-api/main';
import { web } from './shared';
import { webTools } from './server/tools';

/** In the prompt: where facts from the web come from. */
const WEB_NOTE =
  'For facts you need from the web, use web_search then web_fetch (fast, no tab); a page that needs scripts, sign-in or clicking needs the browser.';

/** Web search and page reading as a feature. The search provider and its key come from the app's settings, read when a search runs. */
export const webMain: MainFeature = {
  manifest: web,
  setup(context) {
    const { settings } = context.core!;

    return {
      agentExtension: {
        promptNoteInEveryMode: (toolNames) => (toolNames.has('web_search') ? `\n\n${WEB_NOTE}` : '')
      },
      tools: () =>
        webTools(undefined, undefined, () => ({
          provider: settings.searchProvider,
          apiKey: settings.getSearchKey(settings.searchProvider),
          searxngUrl: settings.searxngUrl
        }))
    };
  }
};
