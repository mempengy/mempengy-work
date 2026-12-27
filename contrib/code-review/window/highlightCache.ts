import hljs from 'highlight.js/lib/common';

const EXT_LANG: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  md: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
  json: 'json',
  css: 'css',
  html: 'xml',
  sh: 'bash',
  sql: 'sql'
};

const MAX_CACHED_LINES = 30_000;
const cache = new Map<string, string | null>();

export function languageFor(path: string): string | undefined {
  const ext = (path.split('.').pop() ?? '').toLowerCase();
  const lang = EXT_LANG[ext] ?? ext;

  return lang && hljs.getLanguage(lang) ? lang : undefined;
}

/**
 * The highlighted HTML of one piece of code, or null when it has no language or highlighting fails.
 * Remembered by language and text, so a card that is drawn again, a context line shown on both sides, and a line that
 * repeats across files are highlighted once.
 */
export function highlightText(language: string | undefined, text: string): string | null {
  if (!language || !text) {
    return null;
  }

  const key = `${language}\0${text}`;
  const known = cache.get(key);
  if (known !== undefined) {
    return known;
  }

  let html: string | null = null;
  try {
    html = hljs.highlight(text, { language, ignoreIllegals: true }).value;
  } catch {
    html = null;
  }

  if (cache.size >= MAX_CACHED_LINES) {
    cache.clear();
  }

  cache.set(key, html);

  return html;
}
