/** Matches a standalone `[[doc:123]]` or `[[doc:123|Title]]` marker in chat or Markdown. */
export const DOC_LINK = /^\\?\[\\?\[doc:\s*(\d+)(?:\s*\\?\|\s*([^\]\\]*?))?\s*\\?\]\\?\]$/;

export const docLinkMarker = (id: number, title?: string) => (title?.trim() ? `[[doc:${id}|${title.replace(/[\[\]|\n]/g, ' ').trim()}]]` : `[[doc:${id}]]`);

export function parseDocLink(text: string): { id: number; title: string } | null {
  const match = text.trim().match(DOC_LINK);
  if (!match) {
    return null;
  }

  const id = Number(match[1]);
  if (!Number.isInteger(id) || id <= 0) {
    return null;
  }

  return { id, title: (match[2] ?? '').trim() };
}
