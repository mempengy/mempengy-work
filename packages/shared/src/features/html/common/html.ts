// Shared helpers & strict CSP wrapper for sandboxed HTML/CSS mockup artifacts (`kind: 'html'`).

export type HtmlViewport = 'full' | 'desktop' | 'tablet' | 'mobile';

export const HTML_VIEWPORT_WIDTH: Record<HtmlViewport, number | null> = {
  full: null,
  desktop: 1280,
  tablet: 768,
  mobile: 390
};

/** Matches a standalone `[[html:123]]` or `[[html:123|Title]]` marker, tolerating markdown-escaped brackets. */
export const HTML_LINK = /^\\?\[\\?\[html:\s*(\d+)(?:\s*\\?\|\s*([^\]\\]*?))?\s*\\?\]\\?\]$/;

export const htmlLinkMarker = (id: number, title?: string) => (title?.trim() ? `[[html:${id}|${title.replace(/[\[\]|\n]/g, ' ').trim()}]]` : `[[html:${id}]]`);

export function parseHtmlLink(text: string): { id: number; title: string } | null {
  const match = text.trim().match(HTML_LINK);
  if (!match) {
    return null;
  }

  const id = Number(match[1]);
  if (!Number.isInteger(id) || id <= 0) {
    return null;
  }

  return { id, title: (match[2] ?? '').trim() };
}

/** Strict CSP injected into every mockup iframe so it cannot reach the network or load remote scripts/assets. */
export const MOCKUP_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;";

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${MOCKUP_CSP}">`;
const BASE_STYLE = '<style>*,*::before,*::after{box-sizing:border-box}html,body{margin:0;padding:0}</style>';

/**
 * Wrap raw HTML (either a full `<!doctype html>` document or a body fragment) with a strict CSP meta tag
 * for safe rendering inside `<iframe sandbox="allow-scripts" srcDoc={...}>`.
 */
export function buildMockupSrcDoc(html: string): string {
  const trimmed = (html ?? '').trim();
  const hasDoc = /<!doctype\s+html/i.test(trimmed) || /<html[\s>]/i.test(trimmed);
  if (!hasDoc) {
    return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="UTF-8">\n<meta name="viewport" content="width=device-width, initial-scale=1.0">\n${CSP_META}\n${BASE_STYLE}\n</head>\n<body>\n${trimmed}\n</body>\n</html>`;
  }

  // Strip any agent-supplied CSP meta tag so ours always wins.
  const cleaned = trimmed.replace(/<meta[^>]+http-equiv=["']?Content-Security-Policy["']?[^>]*>/gi, '');
  if (/<head[\s>]/i.test(cleaned)) {
    return cleaned.replace(/<head([^>]*)>/i, `<head$1>\n${CSP_META}\n`);
  }

  if (/<html[\s>]/i.test(cleaned)) {
    return cleaned.replace(/<html([^>]*)>/i, `<html$1>\n<head><meta charset="UTF-8">${CSP_META}</head>\n`);
  }

  return `${CSP_META}\n${cleaned}`;
}

export function validateHtml(html: string): string {
  const trimmed = String(html ?? '').trim();
  if (!trimmed) {
    throw new Error('HTML content cannot be empty.');
  }

  return trimmed;
}
