import { implement, type MainFeature } from '@mempengy/feature-api/main';
import { isSearchProvider, SEARCH_PROVIDERS, type SearchProviderId, type SearchSettingsView } from '@mempengy/shared/features/web/common/providers';
import { web, webContract } from '@mempengy/shared/features/web/shared';
import { searchGatewaySecrets } from './server/gateway';
import { webTools } from './server/tools';

/** In the prompt: where facts from the web come from. */
const WEB_NOTE =
  'For facts you need from the web, use web_search then web_fetch (fast, no tab); a page that needs scripts, sign-in or clicking needs the browser.';

/** What the feature keeps in its settings file. The keys are kept apart, encrypted. */
interface SearchChoice {
  provider: SearchProviderId;
  searxngUrl: string;
}

const DEFAULT_CHOICE: SearchChoice = { provider: 'duckduckgo', searxngUrl: '' };

/** Web search and page reading as a feature. The provider, its address and its key are the feature's own settings, read when a search runs. */
export const webMain: MainFeature = {
  manifest: web,
  gatewaySecrets: searchGatewaySecrets,
  setup(context) {
    const choice = (): SearchChoice => {
      const saved = context.settings.read(DEFAULT_CHOICE);

      return {
        provider: isSearchProvider(saved.provider) ? saved.provider : DEFAULT_CHOICE.provider,
        searxngUrl: typeof saved.searxngUrl === 'string' ? saved.searxngUrl : ''
      };
    };

    const view = (): SearchSettingsView => ({
      ...choice(),
      keys: Object.fromEntries(SEARCH_PROVIDERS.map(({ id }) => [id, context.secrets.has(id)])) as Record<SearchProviderId, boolean>
    });

    return {
      agentExtension: {
        promptNoteInEveryMode: (toolNames) => (toolNames.has('web_search') ? `\n\n${WEB_NOTE}` : '')
      },
      tools: () =>
        webTools(undefined, undefined, () => {
          const { provider, searxngUrl } = choice();

          return { provider, apiKey: context.secrets.get(provider), searxngUrl };
        }),
      ipc: implement(webContract, {
        settings: view,
        setSearch: (patch) => {
          const next = choice();
          if (isSearchProvider(patch.provider)) {
            next.provider = patch.provider;
          }

          if (typeof patch.searxngUrl === 'string') {
            next.searxngUrl = patch.searxngUrl.trim().replace(/\/+$/, '');
          }

          context.settings.write(next);

          return view();
        },
        setKey: (provider, key) => {
          if (isSearchProvider(provider)) {
            context.secrets.set(provider, key);
          }

          return view();
        },
        clearKey: (provider) => {
          if (isSearchProvider(provider)) {
            context.secrets.remove(provider);
          }

          return view();
        }
      })
    };
  }
};
