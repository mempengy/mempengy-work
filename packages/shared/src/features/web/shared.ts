/** Searching the web and reading pages, without driving the browser. */
import { defineContract, type ContribTool, type FeatureManifest } from '../../feature-api/contract';
import type { SearchProviderId, SearchSettingsView } from './common/providers';

/** The researcher helper gets both, and any sub-agent that only reads may use them. */
const reading: ContribTool = { effect: 'web', subagentRead: true, forResearch: true, limits: { repeat: 'guard', rereadable: true } };

/** What the Web search page in Settings asks of the main process. Each call answers with the settings as they now are. */
export interface WebApi {
  settings(): SearchSettingsView;
  setSearch(patch: { provider?: SearchProviderId; searxngUrl?: string }): SearchSettingsView;
  setKey(provider: SearchProviderId, key: string): SearchSettingsView;
  clearKey(provider: SearchProviderId): SearchSettingsView;
}

export const webContract = defineContract<WebApi, Record<string, never>>('web', {
  placement: {
    setSearch: 'control',
    settings: 'control',
    setKey: 'control',
    clearKey: 'control'
  }
});

export const web: FeatureManifest = {
  id: 'web',
  ipc: webContract,
  capabilities: ['agent-extension'],
  tools: { web_search: reading, web_fetch: reading }
};
