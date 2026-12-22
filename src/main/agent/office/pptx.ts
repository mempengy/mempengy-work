import PptxGenJS from 'pptxgenjs';
import { dropDanglingParts } from '../../../shared/ooxml';
import { agenda, cards, CW, diagram, fill, funnel, H, icon, matrix, MX, steps, W } from './pptx-layouts';
import { onColor, themeNamed, THEMES, writeTheme, type Brand, type Theme } from './pptx-theme';

export { THEMES, type Theme };

export const LAYOUTS = [
  'title',
  'section',
  'bullets',
  'two_column',
  'table',
  'chart',
  'image',
  'quote',
  'kpi',
  'closing',
  'cards',
  'process',
  'timeline',
  'funnel',
  'matrix',
  'agenda',
  'statement',
  'image_text',
  'image_full',
  'diagram'
] as const;
export type Layout = (typeof LAYOUTS)[number];

export interface SlideSpec {
  layout: Layout;
  title?: string;
  subtitle?: string;
  /** One line each. Two leading spaces make a sub-point. */
  bullets?: string[];
  left?: string[];
  right?: string[];
  leftTitle?: string;
  rightTitle?: string;
  /** First row is the header. */
  rows?: string[][];
  chart?: {
    type: 'bar' | 'column' | 'line' | 'pie' | 'doughnut';
    labels: string[];
    series: { name: string; values: number[] }[];
    /** A label to pick out in the accent colour; the others turn grey. */
    highlight?: string;
    sort?: 'asc' | 'desc';
    /** Text before and after each number, like "$" and "M". */
    prefix?: string;
    suffix?: string;
  };
  /** The point of a chart, in one line under it. */
  callout?: string;
  /** Cards, steps, stages, quadrants or agenda lines. */
  items?: { title: string; text?: string; icon?: string }[];
  xAxis?: string;
  yAxis?: string;
  nodes?: { id: string; label: string }[];
  edges?: { from: string; to: string; label?: string }[];
  /** Bytes and mime of a picture, already read by the caller. */
  image?: { data: Buffer; mime: string };
  /** Big numbers for the kpi layout, 2 to 4 of them. */
  stats?: { value: string; label: string; icon?: string; delta?: string }[];
  caption?: string;
  quote?: string;
  attribution?: string;
  notes?: string;
}

// ---- plain templates ----
// The layouts a user picks from in the editor ("New slide with layout"). White page, black and grey text, real placeholders, no shapes:
// the user adds the look. Every deck carries them, whatever theme the agent used for its own slides.
const INK = '111111';
const SOFT = '6B6B6B';
const FONT = 'Calibri';
type PH = {
  name: string;
  prompt?: string;
  type: 'title' | 'body' | 'pic';
  x: number;
  y: number;
  w: number;
  h: number;
  size?: number;
  bold?: boolean;
  soft?: boolean;
  bullet?: boolean;
  valign?: 'top' | 'middle' | 'bottom';
  align?: 'left' | 'center';
};

const TEMPLATES: { title: string; holders: PH[] }[] = [
  {
    title: 'Title',
    holders: [
      { name: 'title', prompt: 'Presentation title', type: 'title', x: 1.0, y: 2.3, w: 11.3, h: 1.6, size: 48, bold: true, valign: 'bottom' },
      {
        name: 'subtitle',
        prompt: 'A one-line subtitle for the presentation.',
        type: 'body',
        x: 1.0,
        y: 4.1,
        w: 11.3,
        h: 1.0,
        size: 24,
        soft: true,
        valign: 'top'
      }
    ]
  },
  {
    title: 'Title + body',
    holders: [
      { name: 'title', prompt: 'Slide title', type: 'title', x: 0.9, y: 0.6, w: 11.5, h: 1.0, size: 32, bold: true, valign: 'middle' },
      { name: 'body', prompt: 'Add your text here.', type: 'body', x: 0.9, y: 1.9, w: 11.5, h: 4.8, size: 20, valign: 'top' }
    ]
  },
  {
    title: 'Bullets',
    holders: [
      { name: 'title', prompt: 'Slide title', type: 'title', x: 0.9, y: 0.6, w: 11.5, h: 1.0, size: 32, bold: true, valign: 'middle' },
      { name: 'body', prompt: 'First point', type: 'body', x: 0.9, y: 1.9, w: 11.5, h: 4.8, size: 22, bullet: true, valign: 'top' }
    ]
  },
  {
    title: 'Two columns',
    holders: [
      { name: 'title', prompt: 'Slide title', type: 'title', x: 0.9, y: 0.6, w: 11.5, h: 1.0, size: 32, bold: true, valign: 'middle' },
      { name: 'left', prompt: 'Left column', type: 'body', x: 0.9, y: 1.9, w: 5.6, h: 4.8, size: 20, valign: 'top' },
      { name: 'right', prompt: 'Right column', type: 'body', x: 6.8, y: 1.9, w: 5.6, h: 4.8, size: 20, valign: 'top' }
    ]
  },
  {
    title: 'Section',
    holders: [
      { name: 'title', prompt: 'Section title', type: 'title', x: 1.0, y: 2.7, w: 11.3, h: 1.5, size: 40, bold: true, valign: 'bottom' },
      { name: 'subtitle', prompt: 'A short line about this section.', type: 'body', x: 1.0, y: 4.4, w: 11.3, h: 0.9, size: 22, soft: true, valign: 'top' }
    ]
  },
  {
    title: 'Image + caption',
    holders: [
      { name: 'title', prompt: 'Slide title', type: 'title', x: 0.9, y: 0.6, w: 11.5, h: 1.0, size: 32, bold: true, valign: 'middle' },
      { name: 'image', type: 'pic', x: 0.9, y: 1.8, w: 11.5, h: 4.3 },
      { name: 'caption', prompt: 'Add a caption.', type: 'body', x: 0.9, y: 6.25, w: 11.5, h: 0.6, size: 16, soft: true, align: 'center', valign: 'top' }
    ]
  },
  { title: 'Blank', holders: [] }
];

/** Defines the plain layouts on a deck being built. */
function definePlainTemplates(pres: PptxGenJS): void {
  for (const tpl of TEMPLATES) {
    pres.defineSlideMaster({
      title: tpl.title,
      background: { color: 'FFFFFF' },
      objects: tpl.holders.map((h) => ({
        placeholder: {
          options: {
            name: h.name,
            type: h.type,
            x: h.x,
            y: h.y,
            w: h.w,
            h: h.h,
            ...(h.type === 'pic'
              ? {}
              : {
                  fontFace: FONT,
                  fontSize: h.size,
                  bold: !!h.bold,
                  color: h.soft ? SOFT : INK,
                  valign: h.valign ?? 'top',
                  align: h.align ?? 'left',
                  margin: 0,
                  ...(h.bullet ? { bullet: true } : {})
                })
          },
          text: h.prompt ?? ''
        }
      })) as never
    });
  }
}

/** A deck of one slide on the plain "Title" layout, with a title and subtitle to type over, for the user's "new presentation". */
export async function buildBlankDeck(outputType: 'nodebuffer' | 'arraybuffer' = 'nodebuffer'): Promise<Buffer> {
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_WIDE';
  pres.theme = { headFontFace: FONT, bodyFontFace: FONT };
  definePlainTemplates(pres);
  const s = pres.addSlide({ masterName: 'Title' });
  s.addText('Presentation title', { placeholder: 'title' });
  s.addText('A one-line subtitle for the presentation.', { placeholder: 'subtitle' });

  return tidy((await pres.write({ outputType: 'uint8array' })) as Uint8Array, outputType);
}

/** Font size that keeps a list readable: fewer, shorter lines get larger text. */
export function fitSize(lines: string[], base = 22, min = 14, boxH = 4.6): number {
  const chars = lines.reduce((n, l) => n + Math.max(1, Math.ceil(l.trim().length / 70)), 0); // wrapped lines at ~70 chars
  let size = base;
  while (size > min && chars * (size / 72) * 1.55 > boxH) {
    size -= 1;
  }

  return size;
}

const items = (lines: string[], t: Theme, size: number) =>
  lines.map((l) => {
    const sub = /^\s{2,}/.test(l);

    return {
      text: l.trim(),
      options: {
        bullet: sub ? { indent: 18 } : { indent: 18 },
        indentLevel: sub ? 1 : 0,
        fontSize: sub ? size - 4 : size,
        color: sub ? t.muted : t.text,
        breakLine: true,
        paraSpaceAfter: 8
      }
    };
  });

/** A number format with as many decimals as the data has (up to 4), so a label never rounds 1.4 to "1". */
export function numberFormat(values: number[], prefix = '', suffix = ''): string {
  const decimals = Math.max(0, ...values.map((v) => (String(Number(v.toFixed(4))).split('.')[1] ?? '').length));
  const literal = (s: string) => (s ? `"${s.replace(/"/g, '')}"` : '');

  return `${literal(prefix)}${decimals ? `#,##0.${'0'.repeat(decimals)}` : '#,##0'}${literal(suffix)}`;
}

/** The chart with its bars in order of the first series. Lines keep the order given: it is usually time. */
function sorted(c: NonNullable<SlideSpec['chart']>): NonNullable<SlideSpec['chart']> {
  if (!c.sort || c.type === 'line') {
    return c;
  }

  // A bar chart draws its first label at the bottom, so it takes the opposite order to read the same from the top.
  const up = (c.sort === 'asc') !== (c.type === 'bar');
  const order = c.labels.map((_, i) => i).sort((a, b) => (c.series[0].values[a] - c.series[0].values[b]) * (up ? 1 : -1));

  return { ...c, labels: order.map((i) => c.labels[i]), series: c.series.map((se) => ({ ...se, values: order.map((i) => se.values[i]) })) };
}

/** One colour for one series, so colour only means something when it is meant to. */
function chartColors(c: NonNullable<SlideSpec['chart']>, t: Theme): string[] {
  if (c.type === 'pie' || c.type === 'doughnut') {
    return [...colors(t), ...colors(t)];
  }

  if (c.series.length > 1) {
    return colors(t);
  }

  if (c.highlight && c.type !== 'line') {
    return c.labels.map((l) => (l === c.highlight ? t.accent : t.dark ? '4A5568' : 'C3C9D2'));
  }

  return [t.accent];
}

const colors = (t: Theme) => [t.accent, t.accent2, t.muted, '8E6CEF', 'E4572E', 'F2B134'];

/** A deck from slide specs. Layout, colour and type come from the theme, so the model supplies content only. */
export async function buildDeck(
  opts: { title?: string; theme?: string | Theme; themeName?: string; brand?: Brand; slides: SlideSpec[] },
  outputType: 'nodebuffer' | 'arraybuffer' = 'nodebuffer'
): Promise<Buffer> {
  const t = typeof opts.theme === 'object' ? opts.theme : themeNamed(opts.theme, opts.brand);
  const themeName = opts.themeName ?? (typeof opts.theme === 'string' && opts.theme in THEMES ? opts.theme : 'clean');
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_WIDE';
  pres.title = opts.title ?? opts.slides[0]?.title ?? 'Presentation';
  pres.theme = { headFontFace: t.heading, bodyFontFace: t.body };
  definePlainTemplates(pres);
  pres.defineSlideMaster({
    title: 'CONTENT',
    background: { color: t.bg },
    slideNumber: { x: W - MX - 0.6, y: H - 0.55, w: 0.6, h: 0.3, fontFace: t.body, fontSize: 10, color: t.muted, align: 'right' }
  });
  pres.defineSlideMaster({ title: 'COVER', background: { color: t.dark ? t.bg : t.panel } });

  const heading = (s: PptxGenJS.Slide, title: string | undefined, sub?: string) => {
    s.addShape('rect', { x: MX, y: 0.62, w: 0.09, h: sub ? 0.95 : 0.6, fill: { color: t.accent }, line: { color: t.accent, width: 0 } });
    s.addText(title ?? '', {
      x: MX + 0.25,
      y: 0.5,
      w: CW - 0.25,
      h: 0.85,
      fontFace: t.heading,
      fontSize: (title ?? '').length > 60 ? 24 : 30,
      bold: true,
      color: t.text,
      valign: 'middle',
      fit: 'shrink'
    });
    if (sub) {
      s.addText(sub, { x: MX + 0.25, y: 1.2, w: CW - 0.25, h: 0.4, fontFace: t.body, fontSize: 18, color: t.muted, valign: 'top' });
    }
  };

  const top = (sub?: string) => (sub ? 1.95 : 1.65);

  for (const sp of opts.slides) {
    const cover = COVER_LAYOUTS.includes(sp.layout);
    const s = pres.addSlide({ masterName: cover ? 'COVER' : 'CONTENT' });
    if (sp.notes) {
      s.addNotes(sp.notes);
    }

    const boxed = sp.items ?? [];
    const needItems = (min: number, max: number) => {
      if (boxed.length < min || boxed.length > max) {
        throw new Error(`Slide "${sp.title ?? sp.layout}": the ${sp.layout} layout needs ${min === max ? min : `${min} to ${max}`} items.`);
      }
    };

    const boxCtx = () => ({ s, t, y: top(sp.subtitle) });
    if (sp.layout === 'statement') {
      s.addShape('rect', { x: 1.1, y: 1.7, w: 1.2, h: 0.08, ...fill(t.accent) });
      s.addText(sp.title ?? '', {
        x: 1.1,
        y: 2.0,
        w: W - 2.2,
        h: 3.0,
        fontFace: t.heading,
        fontSize: (sp.title ?? '').length > 80 ? 34 : 44,
        bold: true,
        color: t.text,
        valign: 'middle',
        fit: 'shrink'
      });
      if (sp.subtitle) {
        s.addText(sp.subtitle, { x: 1.1, y: 5.2, w: W - 2.2, h: 0.9, fontFace: t.body, fontSize: 20, color: t.muted, valign: 'top' });
      }
    } else if (sp.layout === 'image_full' && sp.image) {
      s.addImage({ data: `${sp.image.mime};base64,${sp.image.data.toString('base64')}`, x: 0, y: 0, w: W, h: H, sizing: { type: 'cover', w: W, h: H } });
      s.addShape('rect', {
        x: 0,
        y: 4.6,
        w: W,
        h: H - 4.6,
        fill: { color: '000000', transparency: 35 },
        line: { color: '000000', width: 0, transparency: 100 }
      });
      s.addText(sp.title ?? '', {
        x: 1.0,
        y: 4.9,
        w: W - 2,
        h: 1.3,
        fontFace: t.heading,
        fontSize: 40,
        bold: true,
        color: 'FFFFFF',
        valign: 'bottom',
        fit: 'shrink'
      });
      if (sp.subtitle) {
        s.addText(sp.subtitle, { x: 1.0, y: 6.3, w: W - 2, h: 0.6, fontFace: t.body, fontSize: 20, color: 'FFFFFF', valign: 'top' });
      }
    } else if (sp.layout === 'image_text' && sp.image) {
      s.addImage({
        data: `${sp.image.mime};base64,${sp.image.data.toString('base64')}`,
        x: W / 2 + 0.4,
        y: 0,
        w: W / 2 - 0.4,
        h: H,
        sizing: { type: 'cover', w: W / 2 - 0.4, h: H }
      });
      const w = W / 2 - MX;
      s.addText(sp.title ?? '', { x: MX, y: 0.6, w, h: 1.5, fontFace: t.heading, fontSize: 30, bold: true, color: t.text, valign: 'bottom', fit: 'shrink' });
      s.addShape('rect', { x: MX, y: 2.3, w: 0.9, h: 0.06, ...fill(t.accent) });
      const lines = sp.bullets ?? (sp.subtitle ? [sp.subtitle] : []);
      if (lines.length) {
        s.addText(items(lines, t, fitSize(lines, 22, 15, 3.8)), { x: MX, y: 2.6, w, h: 4.0, fontFace: t.body, valign: 'top', fit: 'shrink' });
      }
    } else if (sp.layout === 'cards') {
      heading(s, sp.title, sp.subtitle);
      needItems(2, 6);
      await cards(boxCtx(), boxed);
    } else if (sp.layout === 'process' || sp.layout === 'timeline') {
      heading(s, sp.title, sp.subtitle);
      needItems(2, 6);
      await steps(boxCtx(), boxed, sp.layout === 'timeline');
    } else if (sp.layout === 'funnel') {
      heading(s, sp.title, sp.subtitle);
      needItems(2, 6);
      await funnel(boxCtx(), boxed);
    } else if (sp.layout === 'matrix') {
      heading(s, sp.title, sp.subtitle);
      needItems(4, 4);
      await matrix(boxCtx(), boxed, sp.xAxis, sp.yAxis);
    } else if (sp.layout === 'agenda') {
      heading(s, sp.title, sp.subtitle);
      needItems(2, 7);
      await agenda(boxCtx(), boxed);
    } else if (sp.layout === 'diagram' && sp.nodes?.length) {
      heading(s, sp.title, sp.subtitle);
      diagram(boxCtx(), sp.nodes, sp.edges ?? []);
    } else if (sp.layout === 'title' || sp.layout === 'closing') {
      s.addShape('rect', { x: 0, y: 0, w: 0.35, h: H, fill: { color: t.accent }, line: { color: t.accent, width: 0 } });
      s.addText(sp.title ?? '', {
        x: 1.1,
        y: 2.2,
        w: W - 2.2,
        h: 1.8,
        fontFace: t.heading,
        fontSize: (sp.title ?? '').length > 40 ? 38 : 48,
        bold: true,
        color: t.text,
        valign: 'bottom',
        fit: 'shrink'
      });
      if (sp.subtitle) {
        s.addText(sp.subtitle, { x: 1.1, y: 4.2, w: W - 2.2, h: 1.2, fontFace: t.body, fontSize: 24, color: t.muted, valign: 'top' });
      }
    } else if (sp.layout === 'section') {
      s.addText(sp.title ?? '', {
        x: 1.1,
        y: 2.6,
        w: W - 2.2,
        h: 1.4,
        fontFace: t.heading,
        fontSize: 40,
        bold: true,
        color: t.accent,
        valign: 'middle',
        fit: 'shrink'
      });
      s.addShape('rect', { x: 1.1, y: 4.1, w: 1.2, h: 0.06, fill: { color: t.accent2 }, line: { color: t.accent2, width: 0 } });
      if (sp.subtitle) {
        s.addText(sp.subtitle, { x: 1.1, y: 4.35, w: W - 2.2, h: 0.9, fontFace: t.body, fontSize: 22, color: t.muted, valign: 'top' });
      }
    } else if (sp.layout === 'bullets') {
      heading(s, sp.title, sp.subtitle);
      const lines = sp.bullets ?? [];
      const y = top(sp.subtitle);
      s.addText(items(lines, t, fitSize(lines, 30, 16, H - y - 0.9)), {
        x: MX + 0.25,
        y,
        w: CW - 0.25,
        h: H - y - 0.9,
        fontFace: t.body,
        valign: 'top',
        fit: 'shrink'
      });
    } else if (sp.layout === 'two_column') {
      heading(s, sp.title, sp.subtitle);
      const y = top(sp.subtitle);
      const colW = (CW - 0.5) / 2;
      (
        [
          [sp.leftTitle, sp.left ?? [], MX],
          [sp.rightTitle, sp.right ?? [], MX + colW + 0.5]
        ] as const
      ).forEach(([ct, lines, x]) => {
        s.addShape('roundRect', { x, y, w: colW, h: H - y - 0.9, fill: { color: t.panel }, line: { color: t.panel, width: 0 }, rectRadius: 0.08 });
        let cy = y + 0.2;
        if (ct) {
          s.addText(ct, { x: x + 0.25, y: cy, w: colW - 0.5, h: 0.5, fontFace: t.heading, fontSize: 22, bold: true, color: t.accent, valign: 'middle' });
          cy += 0.6;
        }

        s.addText(items(lines, t, fitSize(lines, 24, 15, H - cy - 1.1)), {
          x: x + 0.25,
          y: cy,
          w: colW - 0.5,
          h: H - cy - 1.1,
          fontFace: t.body,
          valign: 'top',
          fit: 'shrink'
        });
      });
    } else if (sp.layout === 'table') {
      heading(s, sp.title, sp.subtitle);
      const rows = sp.rows ?? [];
      const y = top(sp.subtitle);
      const fs = rows.length > 10 ? 13 : rows.length > 6 ? 16 : 20;
      const num = (c: string) => /^[-+]?[\d.,%$€£]+[kKmMbB]?$/.test(c.trim());
      s.addTable(
        rows.map((r, ri) =>
          r.map((c) => ({
            text: c,
            options: {
              bold: ri === 0,
              color: ri === 0 ? (t.dark ? t.bg : 'FFFFFF') : t.text,
              fill: { color: ri === 0 ? t.accent : ri % 2 ? t.bg : t.panel },
              align: ri > 0 && num(c) ? ('right' as const) : ('left' as const),
              fontFace: t.body,
              fontSize: fs,
              valign: 'middle' as const,
              margin: [0.06, 0.12, 0.06, 0.12] as [number, number, number, number]
            }
          }))
        ),
        {
          x: MX,
          y,
          w: CW,
          border: { type: 'solid', pt: 0.5, color: t.dark ? '2C3A50' : 'DDE2EA' },
          rowH: Math.min(0.8, (H - y - 1) / Math.max(rows.length, 1))
        }
      );
    } else if (sp.layout === 'chart' && sp.chart) {
      heading(s, sp.title, sp.subtitle);
      const y = top(sp.subtitle);
      const c = sorted(sp.chart);
      const plotH = H - y - 0.9 - (sp.callout ? 0.75 : 0);
      if (sp.callout) {
        const cy = y + plotH + 0.15;
        s.addShape('rect', { x: MX, y: cy + 0.05, w: 0.08, h: 0.45, ...fill(t.accent) });
        s.addText(sp.callout, {
          x: MX + 0.2,
          y: cy,
          w: CW - 0.2,
          h: 0.55,
          fontFace: t.body,
          fontSize: 18,
          bold: true,
          color: t.text,
          valign: 'middle',
          fit: 'shrink'
        });
      }

      const side = sp.bullets?.length ? sp.bullets : null;
      const chartW = side ? CW * 0.62 : CW;
      if (side) {
        const x = MX + chartW + 0.3;
        const w = CW - chartW - 0.3;
        const size = fitSize(side, 20, 14, plotH - 0.4);
        // Only as tall as the text, centred on the chart.
        const needed = side.reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 30)), 0) * (size / 72) * 1.5 + side.length * 0.12 + 0.4;
        const h = Math.min(plotH, needed);
        const py = y + (plotH - h) / 2;
        s.addShape('roundRect', { x, y: py, w, h, ...fill(t.panel), rectRadius: 0.08 });
        s.addText(items(side, t, size), { x: x + 0.2, y: py + 0.1, w: w - 0.4, h: h - 0.2, fontFace: t.body, valign: 'middle', fit: 'shrink' });
      }

      const data = c.series.map((se) => ({ name: se.name, labels: c.labels, values: se.values }));
      const pie = c.type === 'pie' || c.type === 'doughnut';
      const type =
        c.type === 'bar' || c.type === 'column'
          ? (pres as any).charts.BAR
          : c.type === 'line'
            ? (pres as any).charts.LINE
            : c.type === 'pie'
              ? (pres as any).charts.PIE
              : (pres as any).charts.DOUGHNUT;
      s.addChart(type, data, {
        x: MX,
        y,
        w: chartW,
        h: plotH,
        chartColors: chartColors(c, t),
        barDir: c.type === 'bar' ? 'bar' : 'col',
        barGapWidthPct: 60,
        showLegend: pie || c.series.length > 1,
        legendPos: 'b',
        legendFontSize: 12,
        legendColor: t.muted,
        catAxisLabelColor: t.muted,
        valAxisLabelColor: t.muted,
        catAxisLabelFontSize: 12,
        valAxisLabelFontSize: 11,
        valGridLine: { color: t.dark ? '2C3A50' : 'E3E7EE', size: 0.5 },
        catGridLine: { style: 'none' },
        showValue: pie || (c.labels.length <= 8 && c.series.length === 1),
        dataLabelColor: pie ? 'FFFFFF' : t.text,
        dataLabelFontSize: 12,
        dataLabelPosition: pie ? undefined : 'outEnd',
        dataLabelFormatCode: numberFormat(
          c.series.flatMap((se) => se.values),
          c.prefix,
          c.suffix
        ),
        valAxisLabelFormatCode: numberFormat(
          c.series.flatMap((se) => se.values),
          c.prefix,
          c.suffix
        ),
        lineSize: 3,
        lineDataSymbolSize: 8
      } as any);
    } else if (sp.layout === 'image' && sp.image) {
      heading(s, sp.title, sp.subtitle);
      const y = top(sp.subtitle);
      const h = H - y - (sp.caption ? 1.4 : 0.9);
      s.addImage({ data: `${sp.image.mime};base64,${sp.image.data.toString('base64')}`, x: MX, y, w: CW, h, sizing: { type: 'contain', w: CW, h } });
      if (sp.caption) {
        s.addText(sp.caption, { x: MX, y: y + h + 0.1, w: CW, h: 0.4, fontFace: t.body, fontSize: 13, italic: true, color: t.muted, align: 'center' });
      }
    } else if (sp.layout === 'kpi') {
      heading(s, sp.title, sp.subtitle);
      const stats = (sp.stats ?? []).slice(0, 4);
      if (stats.length < 2) {
        throw new Error(`Slide "${sp.title ?? 'kpi'}": the kpi layout needs 2 to 4 stats.`);
      }

      const y = top(sp.subtitle) + 0.3;
      const gap = 0.35;
      const w = (CW - gap * (stats.length - 1)) / stats.length;
      const h = Math.min(3.4, H - y - 1.2);
      for (const [i, st] of stats.entries()) {
        const x = MX + i * (w + gap);
        s.addShape('roundRect', { x, y, w, h, fill: { color: t.panel }, line: { color: t.panel, width: 0 }, rectRadius: 0.08 });
        if (st.icon) {
          await icon({ s, t, y }, st.icon, i % 2 ? t.accent2 : t.accent, x + 0.3, y + 0.25, 0.5);
        } else {
          s.addShape('rect', { x: x + 0.3, y: y + 0.3, w: 0.6, h: 0.06, ...fill(i % 2 ? t.accent2 : t.accent) });
        }

        if (st.delta) {
          const down = st.delta.trim().startsWith('-');
          const color = down ? 'C0392B' : '1E8E5A';
          s.addText(st.delta, {
            shape: 'roundRect',
            x: x + w - 1.35,
            y: y + 0.25,
            w: 1.1,
            h: 0.4,
            rectRadius: 0.1,
            ...fill(color),
            fontFace: t.body,
            fontSize: 14,
            bold: true,
            color: onColor(color),
            align: 'center',
            valign: 'middle',
            margin: 0
          });
        }

        s.addText(st.value, {
          x: x + 0.2,
          y: y + 0.5,
          w: w - 0.4,
          h: h * 0.5,
          fontFace: t.heading,
          fontSize: st.value.length > 8 ? 36 : st.value.length > 5 ? 48 : 60,
          bold: true,
          color: t.text,
          valign: 'middle',
          fit: 'shrink'
        });
        s.addText(st.label, {
          x: x + 0.2,
          y: y + 0.5 + h * 0.5,
          w: w - 0.4,
          h: h * 0.5 - 0.7,
          fontFace: t.body,
          fontSize: 18,
          color: t.muted,
          valign: 'top',
          fit: 'shrink'
        });
      }

      if (sp.caption) {
        s.addText(sp.caption, { x: MX, y: y + h + 0.25, w: CW, h: 0.5, fontFace: t.body, fontSize: 16, color: t.muted });
      }
    } else if (sp.layout === 'quote') {
      s.addText('“', { x: 1.0, y: 1.2, w: 1.5, h: 1.5, fontFace: 'Georgia', fontSize: 120, color: t.accent, valign: 'top' });
      s.addText(sp.quote ?? '', {
        x: 1.6,
        y: 2.4,
        w: W - 3.2,
        h: 2.6,
        fontFace: t.heading,
        fontSize: (sp.quote ?? '').length > 140 ? 26 : 34,
        color: t.text,
        valign: 'middle',
        fit: 'shrink'
      });
      if (sp.attribution) {
        s.addText(`— ${sp.attribution}`, { x: 1.6, y: 5.2, w: W - 3.2, h: 0.5, fontFace: t.body, fontSize: 18, color: t.muted });
      }
    } else {
      const needs = sp.layout === 'chart' ? 'chart' : sp.layout.startsWith('image') ? 'image' : sp.layout === 'diagram' ? 'nodes' : 'content';
      throw new Error(`Slide "${sp.title ?? sp.layout}": layout ${sp.layout} is missing what it needs (${needs}).`);
    }
  }

  const { zip } = await dropDanglingParts((await pres.write({ outputType: 'uint8array' })) as Uint8Array);
  await writeTheme(zip, t, themeName);

  return (await zip.generateAsync({ type: outputType, compression: 'DEFLATE' })) as unknown as Buffer;
}

export const COVER_LAYOUTS: readonly Layout[] = ['title', 'section', 'closing', 'statement', 'image_full'];

/** The deck with manifest entries for missing parts dropped (see dropDanglingParts). */
export async function tidy(bytes: Uint8Array, outputType: 'nodebuffer' | 'arraybuffer' = 'nodebuffer'): Promise<Buffer> {
  const { zip } = await dropDanglingParts(bytes);

  return (await zip.generateAsync({ type: outputType, compression: 'DEFLATE' })) as unknown as Buffer;
}
