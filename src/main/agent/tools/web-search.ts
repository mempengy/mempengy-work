import type { SearchConfig, WebNet } from './web-tools';

/** Asking a search provider, and reading what it answers. */

export const decode = (text: string) =>
  text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, digits) => String.fromCodePoint(Math.min(+digits, 0x10ffff)));

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

/** Results from DuckDuckGo's HTML page, which needs no account or key. */
export function parseSearch(html: string): SearchHit[] {
  const hits: SearchHit[] = [];
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a[^>]+class="result__a"|$)/g;
  for (let match; (match = re.exec(html));) {
    let url = decode(match[1]);
    const wrapped = /[?&]uddg=([^&]+)/.exec(url);
    if (wrapped) {
      url = decodeURIComponent(wrapped[1]);
    }

    if (url.startsWith('//')) {
      url = `https:${url}`;
    }

    if (!/^https?:\/\//.test(url) || /duckduckgo\.com\/y\.js/.test(url)) {
      continue;
    } // ads

    const snip = /class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|td|div)>/.exec(match[3]);
    hits.push({
      title: decode(match[2].replace(/<[^>]+>/g, ''))
        .replace(/\s+/g, ' ')
        .trim(),
      url,
      snippet: decode((snip?.[1] ?? '').replace(/<[^>]+>/g, ''))
        .replace(/\s+/g, ' ')
        .trim()
    });
  }

  return hits;
}

const isDdgChallenge = (html: string): boolean => /anomaly-modal|cc=botnet|captcha|challenge-form/i.test(html);

interface SearchRequest {
  query: string;
  count: number;
  cfg: SearchConfig;
  net: WebNet;
}

/** How every provider is asked: an answer is small, and slow ones are given up on. */
const SEARCH_LIMITS = { maxBytes: 2_000_000, timeoutMs: 15_000 };

const SEARCH_SETTINGS = 'Settings → Advanced → Web search';

function requireKey(cfg: SearchConfig, providerName: string): string {
  if (!cfg.apiKey) {
    throw new Error(`${providerName} is selected, but no API key is saved. Add it in ${SEARCH_SETTINGS}.`);
  }

  return cfg.apiKey;
}

function requirePost(net: WebNet): NonNullable<WebNet['post']> {
  if (!net.post) {
    throw new Error('POST requests are not supported by this network client.');
  }

  return net.post.bind(net);
}

type SearchResponse = Awaited<ReturnType<WebNet['get']>>;

function readResults<TAnswer>(response: SearchResponse, providerName: string, hint = `Check your API key in ${SEARCH_SETTINGS}.`): TAnswer {
  if (response.status >= 400) {
    throw new Error(`${providerName} answered ${response.status}. ${hint}`);
  }

  return JSON.parse(response.body.toString('utf8')) as TAnswer;
}

type RawResult = { title?: string; url?: string; description?: string; content?: string; text?: string };

function toHits(results: RawResult[] | undefined, count: number, snippetOf: (result: RawResult) => string): SearchHit[] {
  return (results ?? [])
    .slice(0, count)
    .map((result) => ({ title: result.title ?? '', url: result.url ?? '', snippet: snippetOf(result) }))
    .filter((hit) => hit.url);
}

const stripTags = (text: string) => text.replace(/<[^>]+>/g, '').trim();

async function searchBrave({ query, count, cfg, net }: SearchRequest): Promise<SearchHit[]> {
  const apiKey = requireKey(cfg, 'Brave Search');
  const response = await net.get(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`, {
    accept: 'application/json',
    headers: { 'X-Subscription-Token': apiKey },
    ...SEARCH_LIMITS
  });
  const json = readResults<{ web?: { results?: RawResult[] } }>(response, 'Brave Search');

  return toHits(json.web?.results, count, (result) => stripTags(result.description ?? ''));
}

async function searchTavily({ query, count, cfg, net }: SearchRequest): Promise<SearchHit[]> {
  const apiKey = requireKey(cfg, 'Tavily');
  const post = requirePost(net);
  const response = await post('https://api.tavily.com/search', {
    body: JSON.stringify({ api_key: apiKey, query, max_results: count }),
    ...SEARCH_LIMITS
  });
  const json = readResults<{ results?: RawResult[] }>(response, 'Tavily');

  return toHits(json.results, count, (result) => (result.content ?? '').trim());
}

async function searchExa({ query, count, cfg, net }: SearchRequest): Promise<SearchHit[]> {
  const apiKey = requireKey(cfg, 'Exa');
  const post = requirePost(net);
  const response = await post('https://api.exa.ai/search', {
    headers: { 'x-api-key': apiKey },
    body: JSON.stringify({ query, numResults: count, contents: { text: { maxCharacters: 400 } } }),
    ...SEARCH_LIMITS
  });
  const json = readResults<{ results?: RawResult[] }>(response, 'Exa');

  return toHits(json.results, count, (result) => (result.text ?? '').replace(/\s+/g, ' ').trim());
}

async function searchSearxng({ query, count, cfg, net }: SearchRequest): Promise<SearchHit[]> {
  const base = (cfg.searxngUrl ?? '').trim().replace(/\/+$/, '');
  if (!base) {
    throw new Error(`SearXNG is selected, but no instance URL is configured. Set it in ${SEARCH_SETTINGS}.`);
  }

  const response = await net.get(`${base}/search?q=${encodeURIComponent(query)}&format=json`, { accept: 'application/json', ...SEARCH_LIMITS });
  const json = readResults<{ results?: RawResult[] }>(response, 'SearXNG', 'Check the instance URL and JSON format support.');

  return toHits(json.results, count, (result) => stripTags(result.content ?? ''));
}

/** The DuckDuckGo HTML endpoint: no key required, but it may be blocked or rate-limited. */
async function searchDuckDuckGo({ query, count, net }: SearchRequest): Promise<SearchHit[]> {
  const response = await net.get(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, { accept: 'text/html', ...SEARCH_LIMITS });
  if (response.status >= 400) {
    throw new Error(`DuckDuckGo answered ${response.status}. Switch search provider in ${SEARCH_SETTINGS}, or use the browser.`);
  }

  const html = response.body.toString('utf8');
  const hits = parseSearch(html).slice(0, count);
  if (!hits.length && isDdgChallenge(html)) {
    throw new Error(`DuckDuckGo returned a bot check instead of search results. Switch search provider in ${SEARCH_SETTINGS}, or use the browser.`);
  }

  return hits;
}

const SEARCHERS: Record<string, (request: SearchRequest) => Promise<SearchHit[]>> = {
  brave: searchBrave,
  tavily: searchTavily,
  exa: searchExa,
  searxng: searchSearxng
};

export async function runSearch(query: string, maxResults: number, cfg: SearchConfig, net: WebNet): Promise<SearchHit[]> {
  const count = Math.min(15, Math.max(1, maxResults));
  const search = SEARCHERS[cfg.provider] ?? searchDuckDuckGo;

  return search({ query, count, cfg, net });
}
