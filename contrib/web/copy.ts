import { featureCopy } from '../../src/feature-api/shared';

/** The web feature's words: its tools in the chat, and its settings page. */
export const copy = featureCopy('web', {
  web_search: {
    done: 'Searched {x}',
    doing: 'Searching {x}',
    query: (text: string) => `the web for “${text}”`,
    unnamed: 'the web'
  },
  web_fetch: {
    done: 'Read {x}',
    doing: 'Reading {x}',
    unnamed: 'a web page'
  },
  providers: {
    exa: {
      label: 'Exa',
      hint: 'Exa API key',
      docs: 'Neural and keyword web search API.'
    },
    tavily: {
      label: 'Tavily',
      docs: 'Search API built for AI agents.'
    },
    brave: {
      label: 'Brave Search',
      docs: 'Fast web search API (free tier available).'
    },
    searxng: {
      label: 'SearXNG (self-hosted)',
      docs: 'Uses the JSON API (/search?format=json).'
    },
    duckduckgo: {
      label: 'DuckDuckGo (free, no key)',
      docs: 'May be blocked on some networks or rate-limited.'
    }
  },
  settings: {
    replace: 'Replace',
    keySaved: 'API key saved',
    noKey: 'No API key saved yet',
    keyHint: (hint: string) => `API key (${hint})`,
    saveUrl: 'Save URL',
    removeKey: 'Remove key',
    detail: (name: string) => `Choose how ${name} searches the web. Keys stay private and encrypted.`
  },
  settingsTab: {
    label: 'Web search',
    blurb: (name: string) => `How ${name} searches the web`
  }
});
