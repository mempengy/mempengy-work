import type PptxGenJS from 'pptxgenjs';
import { CW, MX } from './pptx-layouts';
import type { Theme } from './pptx-theme';
import type { SlideSpec } from './pptx';

/** The slide being drawn: where to draw, how it looks, and what was asked for. */
export interface Page {
  pres: PptxGenJS;
  slide: PptxGenJS.Slide;
  theme: Theme;
  spec: SlideSpec;
}

export function heading({ slide, theme }: Pick<Page, 'slide' | 'theme'>, title: string | undefined, sub?: string) {
  slide.addShape('rect', { x: MX, y: 0.62, w: 0.09, h: sub ? 0.95 : 0.6, fill: { color: theme.accent }, line: { color: theme.accent, width: 0 } });
  slide.addText(title ?? '', {
    x: MX + 0.25,
    y: 0.5,
    w: CW - 0.25,
    h: 0.85,
    fontFace: theme.heading,
    fontSize: (title ?? '').length > 60 ? 24 : 30,
    bold: true,
    color: theme.text,
    valign: 'middle',
    fit: 'shrink'
  });
  if (sub) {
    slide.addText(sub, { x: MX + 0.25, y: 1.2, w: CW - 0.25, h: 0.4, fontFace: theme.body, fontSize: 18, color: theme.muted, valign: 'top' });
  }
}

/** Where the body begins, below the headline. */
export const top = (sub?: string) => (sub ? 1.95 : 1.65);
