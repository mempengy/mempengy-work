import { CW, H, MX, W, fill } from './pptx-layouts';
import { heading, top } from './pptx-page';
import { fitSize, items } from './pptx-text';
import type { Page } from './pptx-page';

/** The slides built around a picture. The caller has checked that there is one. */

export function fullPictureSlide({ slide, theme, spec: sp }: Page) {
  // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
  slide.addImage({ data: `${sp.image!.mime};base64,${sp.image!.data.toString('base64')}`, x: 0, y: 0, w: W, h: H, sizing: { type: 'cover', w: W, h: H } });
  slide.addShape('rect', {
    x: 0,
    y: 4.6,
    w: W,
    h: H - 4.6,
    fill: { color: '000000', transparency: 35 },
    line: { color: '000000', width: 0, transparency: 100 }
  });
  slide.addText(sp.title ?? '', {
    x: 1.0,
    y: 4.9,
    w: W - 2,
    h: 1.3,
    fontFace: theme.heading,
    fontSize: 40,
    bold: true,
    color: 'FFFFFF',
    valign: 'bottom',
    fit: 'shrink'
  });
  if (sp.subtitle) {
    slide.addText(sp.subtitle, { x: 1.0, y: 6.3, w: W - 2, h: 0.6, fontFace: theme.body, fontSize: 20, color: 'FFFFFF', valign: 'top' });
  }
}

export function pictureWithTextSlide({ slide, theme, spec: sp }: Page) {
  slide.addImage({
    // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
    data: `${sp.image!.mime};base64,${sp.image!.data.toString('base64')}`,
    x: W / 2 + 0.4,
    y: 0,
    w: W / 2 - 0.4,
    h: H,
    sizing: { type: 'cover', w: W / 2 - 0.4, h: H }
  });
  const columnWidth = W / 2 - MX;
  slide.addText(sp.title ?? '', {
    x: MX,
    y: 0.6,
    w: columnWidth,
    h: 1.5,
    fontFace: theme.heading,
    fontSize: 30,
    bold: true,
    color: theme.text,
    valign: 'bottom',
    fit: 'shrink'
  });
  slide.addShape('rect', { x: MX, y: 2.3, w: 0.9, h: 0.06, ...fill(theme.accent) });
  const lines = sp.bullets ?? (sp.subtitle ? [sp.subtitle] : []);
  if (lines.length) {
    slide.addText(items(lines, theme, fitSize(lines, 22, 15, 3.8)), {
      x: MX,
      y: 2.6,
      w: columnWidth,
      h: 4.0,
      fontFace: theme.body,
      valign: 'top',
      fit: 'shrink'
    });
  }
}

export function pictureSlide({ slide, theme, spec: sp }: Page) {
  heading({ slide, theme }, sp.title, sp.subtitle);
  const bodyTop = top(sp.subtitle);
  const imageHeight = H - bodyTop - (sp.caption ? 1.4 : 0.9);
  slide.addImage({
    // oxlint-disable-next-line id-denylist -- `data` is a PptxGenJS option name
    data: `${sp.image!.mime};base64,${sp.image!.data.toString('base64')}`,
    x: MX,
    y: bodyTop,
    w: CW,
    h: imageHeight,
    sizing: { type: 'contain', w: CW, h: imageHeight }
  });
  if (sp.caption) {
    slide.addText(sp.caption, {
      x: MX,
      y: bodyTop + imageHeight + 0.1,
      w: CW,
      h: 0.4,
      fontFace: theme.body,
      fontSize: 13,
      italic: true,
      color: theme.muted,
      align: 'center'
    });
  }
}
