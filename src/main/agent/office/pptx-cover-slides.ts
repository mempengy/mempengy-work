import { H, W, fill } from './pptx-layouts';
import type { Page } from './pptx-page';

/** The slides that are mostly words set large: title, section, closing, statement, quote. */

export function statementSlide({ slide, theme, spec: sp }: Page) {
  slide.addShape('rect', { x: 1.1, y: 1.7, w: 1.2, h: 0.08, ...fill(theme.accent) });
  slide.addText(sp.title ?? '', {
    x: 1.1,
    y: 2.0,
    w: W - 2.2,
    h: 3.0,
    fontFace: theme.heading,
    fontSize: (sp.title ?? '').length > 80 ? 34 : 44,
    bold: true,
    color: theme.text,
    valign: 'middle',
    fit: 'shrink'
  });
  if (sp.subtitle) {
    slide.addText(sp.subtitle, { x: 1.1, y: 5.2, w: W - 2.2, h: 0.9, fontFace: theme.body, fontSize: 20, color: theme.muted, valign: 'top' });
  }
}

export function titleSlide({ slide, theme, spec: sp }: Page) {
  slide.addShape('rect', { x: 0, y: 0, w: 0.35, h: H, fill: { color: theme.accent }, line: { color: theme.accent, width: 0 } });
  slide.addText(sp.title ?? '', {
    x: 1.1,
    y: 2.2,
    w: W - 2.2,
    h: 1.8,
    fontFace: theme.heading,
    fontSize: (sp.title ?? '').length > 40 ? 38 : 48,
    bold: true,
    color: theme.text,
    valign: 'bottom',
    fit: 'shrink'
  });
  if (sp.subtitle) {
    slide.addText(sp.subtitle, { x: 1.1, y: 4.2, w: W - 2.2, h: 1.2, fontFace: theme.body, fontSize: 24, color: theme.muted, valign: 'top' });
  }
}

export function sectionSlide({ slide, theme, spec: sp }: Page) {
  slide.addText(sp.title ?? '', {
    x: 1.1,
    y: 2.6,
    w: W - 2.2,
    h: 1.4,
    fontFace: theme.heading,
    fontSize: 40,
    bold: true,
    color: theme.accent,
    valign: 'middle',
    fit: 'shrink'
  });
  slide.addShape('rect', { x: 1.1, y: 4.1, w: 1.2, h: 0.06, fill: { color: theme.accent2 }, line: { color: theme.accent2, width: 0 } });
  if (sp.subtitle) {
    slide.addText(sp.subtitle, { x: 1.1, y: 4.35, w: W - 2.2, h: 0.9, fontFace: theme.body, fontSize: 22, color: theme.muted, valign: 'top' });
  }
}

export function quoteSlide({ slide, theme, spec: sp }: Page) {
  slide.addText('“', { x: 1.0, y: 1.2, w: 1.5, h: 1.5, fontFace: 'Georgia', fontSize: 120, color: theme.accent, valign: 'top' });
  slide.addText(sp.quote ?? '', {
    x: 1.6,
    y: 2.4,
    w: W - 3.2,
    h: 2.6,
    fontFace: theme.heading,
    fontSize: (sp.quote ?? '').length > 140 ? 26 : 34,
    color: theme.text,
    valign: 'middle',
    fit: 'shrink'
  });
  if (sp.attribution) {
    slide.addText(`— ${sp.attribution}`, { x: 1.6, y: 5.2, w: W - 3.2, h: 0.5, fontFace: theme.body, fontSize: 18, color: theme.muted });
  }
}
