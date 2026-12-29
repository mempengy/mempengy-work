import { implement, implementPart, type FeatureContext, type MainFeature } from '@mempengy/feature-api/main';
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

/** The search settings and keys, over whatever keeps them. */
function searchSettings(context: Pick<FeatureContext, 'settings' | 'secrets'>) {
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

  const handlers = {
    settings: view,
    setSearch: (patch: Partial<SearchChoice>) => {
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
    setKey: (provider: SearchProviderId, key: string) => {
      if (isSearchProvider(provider)) {
        context.secrets.set(provider, key);
      }

      return view();
    },
    clearKey: (provider: SearchProviderId) => {
      if (isSearchProvider(provider)) {
        context.secrets.remove(provider);
      }

      return view();
    }
  };

  return { choice, handlers };
}

/** Web search and page reading as a feature. The provider, its address and its key are the feature's own settings, read when a search runs. */
export const webMain: MainFeature = {
  manifest: web,
  gatewaySecrets: searchGatewaySecrets,
  controlSetup: (context) => ({ ipc: implementPart(webContract, searchSettings(context).handlers) }),
  setup(context) {
    const { choice, handlers } = searchSettings(context);

    return {
      agentExtension: {
        promptNoteInEveryMode: (toolNames) => (toolNames.has('web_search') ? `\n\n${WEB_NOTE}` : '')
      },
      tools: () =>
        webTools(undefined, undefined, () => {
          const { provider, searxngUrl } = choice();

          return { provider, apiKey: context.secrets.get(provider), searxngUrl };
        }),
      ipc: implement(webContract, handlers)
    };
  }
};
