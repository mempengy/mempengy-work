/** Matches a standalone `[[doc:123]]` or `[[doc:123|Title]]` marker in chat or Markdown. */
export const DOC_LINK = /^\\?\[\\?\[doc:\s*(\d+)(?:\s*\\?\|\s*([^\]\\]*?))?\s*\\?\]\\?\]$/;

export const docLinkMarker = (id: number, title?: string) => (title?.trim() ? `[[doc:${id}|${title.replace(/[\[\]|\n]/g, ' ').trim()}]]` : `[[doc:${id}]]`);

export function parseDocLink(text: string): { id: number; title: string } | null {
  const m = text.trim().match(DOC_LINK);
  if (!m) {
    return null;
  }

  const id = Number(m[1]);
  if (!Number.isInteger(id) || id <= 0) {
    return null;
  }

  return { id, title: (m[2] ?? '').trim() };
}
