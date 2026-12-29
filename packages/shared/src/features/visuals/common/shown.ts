import { FRAME_SCHEME } from '../../../feature-api/shared';

/** A picture or a pre-built page the agent put in its reply. The files are served from `com.mempengy.work.frame://<id>/`. */
export interface Shown {
  id: string;
  kind: 'image' | 'page';
  title: string;
  /** The picture, or the page's HTML file, relative to the id's root. */
  entry: string;
  /** A page's fixed height in px. Without one the page sizes the frame itself. */
  height?: number;
  caption?: string;
}

export const FRAME_HEIGHT = { min: 120, start: 360, max: 720 };

function isWebSurface(): boolean {
  const host = globalThis as { window?: { pengy?: { surface?: string } } };

  return host.window?.pengy?.surface === 'web';
}

export const shownUrl = (shown: Pick<Shown, 'id' | 'entry'>): string => {
  const encodedEntry = shown.entry.split('/').map(encodeURIComponent).join('/');
  if (isWebSurface()) {
    return `/frames/${encodeURIComponent(shown.id)}/${encodedEntry}`;
  }

  return `${FRAME_SCHEME}://${shown.id}/${encodedEntry}`;
};

export const clampHeight = (height: number): number => Math.min(FRAME_HEIGHT.max, Math.max(FRAME_HEIGHT.min, Math.round(height)));

/** The most the files of one shown thing may take together. */
export const MAX_SHOWN_BYTES = 25 * 1024 * 1024;
