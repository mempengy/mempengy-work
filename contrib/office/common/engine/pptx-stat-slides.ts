import { CW, H, icon, MX, fill } from './pptx-layouts';
import { heading, top } from './pptx-page';
import { onColor } from './pptx-theme';
import type { Page } from './pptx-page';
import type { SlideSpec } from './pptx';

type Stat = NonNullable<SlideSpec['stats']>[number];
type Box = { left: number; top: number; width: number; height: number };

function statFontSize(value: string): number {
  if (value.length > 8) {
    return 36;
  }

  return value.length > 5 ? 48 : 60;
}

/** The change beside a big number: red when it starts with a minus, else green. */
function deltaBadge({ slide, theme }: Pick<Page, 'slide' | 'theme'>, delta: string, { left, top: cardTop, width }: Box) {
  const color = delta.trim().startsWith('-') ? 'C0392B' : '1E8E5A';
  slide.addText(delta, {
    shape: 'roundRect',
    x: left + width - 1.35,
    y: cardTop + 0.25,
    w: 1.1,
    h: 0.4,
    rectRadius: 0.1,
    ...fill(color),
    fontFace: theme.body,
    fontSize: 14,
    bold: true,
    color: onColor(color),
    align: 'center',
    valign: 'middle',
    margin: 0
  });
}

async function statCard({ slide, theme }: Pick<Page, 'slide' | 'theme'>, st: Stat, box: Box, accent: string) {
  const { left, top, width, height } = box;
  slide.addShape('roundRect', {
    x: left,
    y: top,
    w: width,
    h: height,
    fill: { color: theme.panel },
    line: { color: theme.panel, width: 0 },
    rectRadius: 0.08
  });
  if (st.icon) {
    await icon({ s: slide, t: theme, y: top }, st.icon, { color: accent, left: left + 0.3, top: top + 0.25, size: 0.5 });
  } else {
    slide.addShape('rect', { x: left + 0.3, y: top + 0.3, w: 0.6, h: 0.06, ...fill(accent) });
  }

  if (st.delta) {
    deltaBadge({ slide, theme }, st.delta, box);
  }

  slide.addText(st.value, {
    x: left + 0.2,
    y: top + 0.5,
    w: width - 0.4,
    h: height * 0.5,
    fontFace: theme.heading,
    fontSize: statFontSize(st.value),
    bold: true,
    color: theme.text,
    valign: 'middle',
    fit: 'shrink'
  });
  slide.addText(st.label, {
    x: left + 0.2,
    y: top + 0.5 + height * 0.5,
    w: width - 0.4,
    h: height * 0.5 - 0.7,
    fontFace: theme.body,
    fontSize: 18,
    color: theme.muted,
    valign: 'top',
    fit: 'shrink'
  });
}

export async function statsSlide({ slide, theme, spec: sp }: Page): Promise<void> {
  heading({ slide, theme }, sp.title, sp.subtitle);
  const stats = (sp.stats ?? []).slice(0, 4);
  if (stats.length < 2) {
    throw new Error(`Slide "${sp.title ?? 'kpi'}": the kpi layout needs 2 to 4 stats.`);
  }

  const bodyTop = top(sp.subtitle) + 0.3;
  const gap = 0.35;
  const statWidth = (CW - gap * (stats.length - 1)) / stats.length;
  const statHeight = Math.min(3.4, H - bodyTop - 1.2);
  for (const [i, st] of stats.entries()) {
    const box = { left: MX + i * (statWidth + gap), top: bodyTop, width: statWidth, height: statHeight };
    await statCard({ slide, theme }, st, box, i % 2 ? theme.accent2 : theme.accent);
  }

  if (sp.caption) {
    slide.addText(sp.caption, { x: MX, y: bodyTop + statHeight + 0.25, w: CW, h: 0.5, fontFace: theme.body, fontSize: 16, color: theme.muted });
  }
}
