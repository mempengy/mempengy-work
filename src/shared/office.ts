/** The marker that links an Office artifact in chat or a document; it renders as a compact link, like `[[doc:12|Title]]`. */
export const officeLinkMarker = (id: number, title?: string) =>
  title?.trim() ? `[[office:${id}|${title.replace(/[\[\]|\n]/g, ' ').trim()}]]` : `[[office:${id}]]`;

export interface CellWrite {
  cell: string;
  value?: string | number | boolean | null;
  formula?: string;
}

/** Where on a deck an edit landed, so the editor can mark it. */
export interface SlideSpot {
  slideId: string;
  shapeId?: string;
}

/** An agent edit, in the form the open editor can apply. */
export type OfficeLiveChange = { format: 'xlsx'; sheet: string; cells: CellWrite[] } | { format: 'pptx'; update: Uint8Array; at?: SlideSpot };

export type OfficeLiveRequest = { rid: number; docId: number } & ({ op: 'begin' } | { op: 'apply'; version: number; change: OfficeLiveChange });

/** What the editor gives back to `begin`. PowerPoint adds the file it opened and its collaboration state. */
export interface OfficeLiveSession {
  seed?: Uint8Array;
  state?: Uint8Array;
}
