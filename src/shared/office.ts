/** The marker that links an Office artifact in chat or a document; it renders as a compact link, like `[[doc:12|Title]]`. */
export const officeLinkMarker = (id: number, title?: string) => (title?.trim() ? `[[office:${id}|${title.replace(/[\[\]|\n]/g, ' ').trim()}]]` : `[[office:${id}]]`)
