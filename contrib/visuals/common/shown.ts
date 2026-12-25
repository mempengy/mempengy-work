import { FRAME_SCHEME } from '../../../src/feature-api/shared';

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

export const shownUrl = (shown: Pick<Shown, 'id' | 'entry'>): string =>
  `${FRAME_SCHEME}://${shown.id}/${shown.entry.split('/').map(encodeURIComponent).join('/')}`;

export const clampHeight = (height: number): number => Math.min(FRAME_HEIGHT.max, Math.max(FRAME_HEIGHT.min, Math.round(height)));
