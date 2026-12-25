import { copy } from '../copy';

/** The services web_search can ask. */
export type SearchProviderId = 'duckduckgo' | 'brave' | 'tavily' | 'exa' | 'searxng';

export interface SearchProviderInfo {
  id: SearchProviderId;
  label: string;
  needsKey: boolean;
  needsUrl?: boolean;
  hint: string;
  docs: string;
}

export const SEARCH_PROVIDERS: SearchProviderInfo[] = [
  { id: 'duckduckgo', label: copy.providers.duckduckgo.label, needsKey: false, hint: '', docs: copy.providers.duckduckgo.docs },
  { id: 'brave', label: copy.providers.brave.label, needsKey: true, hint: 'BSA…', docs: copy.providers.brave.docs },
  { id: 'tavily', label: copy.providers.tavily.label, needsKey: true, hint: 'tvly-…', docs: copy.providers.tavily.docs },
  { id: 'exa', label: copy.providers.exa.label, needsKey: true, hint: copy.providers.exa.hint, docs: copy.providers.exa.docs },
  {
    id: 'searxng',
    label: copy.providers.searxng.label,
    needsKey: false,
    needsUrl: true,
    hint: 'https://searx.example.com',
    docs: copy.providers.searxng.docs
  }
];

export const isSearchProvider = (value: unknown): value is SearchProviderId => SEARCH_PROVIDERS.some((provider) => provider.id === value);

/** What the window is shown of the search settings: which key is saved, never the key. */
export interface SearchSettingsView {
  provider: SearchProviderId;
  searxngUrl: string;
  keys: Record<SearchProviderId, boolean>;
}
