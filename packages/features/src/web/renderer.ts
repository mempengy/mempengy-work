import { Globe } from 'lucide-preact';
import type { RendererFeature } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/features/web/copy';
import { web } from '@mempengy/shared/features/web/shared';
import { WebSearchSettings } from './window/WebSearchSettings';

/** The address without its scheme: `https://acme.com/pricing` is `acme.com`. */
const hostOf = (url: string) => {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`).host;
  } catch {
    return url;
  }
};

export const webRenderer: RendererFeature = {
  manifest: web,
  settings: { group: 'system', label: copy.settingsTab.label, blurb: copy.settingsTab.blurb, icon: Globe, Component: WebSearchSettings },
  toolWords: {
    web_search: [copy.web_search.done, copy.web_search.doing, (arg) => (arg('query') ? copy.web_search.query(arg('query')) : copy.web_search.unnamed)],
    web_fetch: [copy.web_fetch.done, copy.web_fetch.doing, (arg) => (arg('url') && hostOf(arg('url'))) || copy.web_fetch.unnamed]
  }
};
