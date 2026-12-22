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
  // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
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
      objects: tpl.holders.map((holder) => ({
        placeholder: {
          options: {
            name: holder.name,
            type: holder.type,
            x: holder.x,
            y: holder.y,
            w: holder.w,
            h: holder.h,
            ...(holder.type === 'pic'
              ? {}
              : {
                  fontFace: FONT,
                  fontSize: holder.size,
                  bold: !!holder.bold,
                  color: holder.soft ? SOFT : INK,
                  valign: holder.valign ?? 'top',
                  align: holder.align ?? 'left',
                  margin: 0,
                  ...(holder.bullet ? { bullet: true } : {})
                })
          },
          text: holder.prompt ?? ''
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
  const slide = pres.addSlide({ masterName: 'Title' });
  slide.addText('Presentation title', { placeholder: 'title' });
  slide.addText('A one-line subtitle for the presentation.', { placeholder: 'subtitle' });

  return tidy((await pres.write({ outputType: 'uint8array' })) as Uint8Array, outputType);
}

/** Font size that keeps a list readable: fewer, shorter lines get larger text. */
export function fitSize(lines: string[], base = 22, min = 14, boxH = 4.6): number {
  const chars = lines.reduce((total, line) => total + Math.max(1, Math.ceil(line.trim().length / 70)), 0); // wrapped lines at ~70 chars
  let size = base;
  while (size > min && chars * (size / 72) * 1.55 > boxH) {
    size -= 1;
  }

  return size;
}

const items = (lines: string[], theme: Theme, size: number) =>
  lines.map((line) => {
    const sub = /^\s{2,}/.test(line);

    return {
      text: line.trim(),
      options: {
        bullet: sub ? { indent: 18 } : { indent: 18 },
        indentLevel: sub ? 1 : 0,
        fontSize: sub ? size - 4 : size,
        color: sub ? theme.muted : theme.text,
        breakLine: true,
        paraSpaceAfter: 8
      }
    };
  });

/** A number format with as many decimals as the data has (up to 4), so a label never rounds 1.4 to "1". */
export function numberFormat(values: number[], prefix = '', suffix = ''): string {
  const decimals = Math.max(0, ...values.map((value) => (String(Number(value.toFixed(4))).split('.')[1] ?? '').length));
  const literal = (text: string) => (text ? `"${text.replace(/"/g, '')}"` : '');

  return `${literal(prefix)}${decimals ? `#,##0.${'0'.repeat(decimals)}` : '#,##0'}${literal(suffix)}`;
}

/** The chart with its bars in order of the first series. Lines keep the order given: it is usually time. */
function sorted(chart: NonNullable<SlideSpec['chart']>): NonNullable<SlideSpec['chart']> {
  if (!chart.sort || chart.type === 'line') {
    return chart;
  }

  // A bar chart draws its first label at the bottom, so it takes the opposite order to read the same from the top.
  const up = (chart.sort === 'asc') !== (chart.type === 'bar');
  const order = chart.labels.map((_, i) => i).sort((first, second) => (chart.series[0].values[first] - chart.series[0].values[second]) * (up ? 1 : -1));

  return { ...chart, labels: order.map((i) => chart.labels[i]), series: chart.series.map((se) => ({ ...se, values: order.map((i) => se.values[i]) })) };
}

/** One colour for one series, so colour only means something when it is meant to. */
function chartColors(chart: NonNullable<SlideSpec['chart']>, theme: Theme): string[] {
  if (chart.type === 'pie' || chart.type === 'doughnut') {
    return [...colors(theme), ...colors(theme)];
  }

  if (chart.series.length > 1) {
    return colors(theme);
  }

  if (chart.highlight && chart.type !== 'line') {
    const muted = theme.dark ? '4A5568' : 'C3C9D2';

    return chart.labels.map((label) => (label === chart.highlight ? theme.accent : muted));
  }

  return [theme.accent];
}

const colors = (theme: Theme) => [theme.accent, theme.accent2, theme.muted, '8E6CEF', 'E4572E', 'F2B134'];

/** A deck from slide specs. Layout, colour and type come from the theme, so the model supplies content only. */
export async function buildDeck(
  opts: { title?: string; theme?: string | Theme; themeName?: string; brand?: Brand; slides: SlideSpec[] },
  outputType: 'nodebuffer' | 'arraybuffer' = 'nodebuffer'
): Promise<Buffer> {
  const theme = typeof opts.theme === 'object' ? opts.theme : themeNamed(opts.theme, opts.brand);
  const themeName = opts.themeName ?? (typeof opts.theme === 'string' && opts.theme in THEMES ? opts.theme : 'clean');
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_WIDE';
  pres.title = opts.title ?? opts.slides[0]?.title ?? 'Presentation';
  pres.theme = { headFontFace: theme.heading, bodyFontFace: theme.body };
  definePlainTemplates(pres);
  pres.defineSlideMaster({
    title: 'CONTENT',
    background: { color: theme.bg },
    slideNumber: { x: W - MX - 0.6, y: H - 0.55, w: 0.6, h: 0.3, fontFace: theme.body, fontSize: 10, color: theme.muted, align: 'right' }
  });
  pres.defineSlideMaster({ title: 'COVER', background: { color: theme.dark ? theme.bg : theme.panel } });

  const CHART_SHAPES: Record<string, string> = { bar: 'BAR', column: 'BAR', line: 'LINE', pie: 'PIE' };

  function tableFontSize(rowCount: number): number {
    if (rowCount > 10) {
      return 13;
    }

    return rowCount > 6 ? 16 : 20;
  }

  function statFontSize(value: string): number {
    if (value.length > 8) {
      return 36;
    }

    return value.length > 5 ? 48 : 60;
  }

  /** The slide field a layout cannot do without. */
  function neededBy(layout: Layout): string {
    if (layout === 'chart') {
      return 'chart';
    }

    if (layout.startsWith('image')) {
      return 'image';
    }

    return layout === 'diagram' ? 'nodes' : 'content';
  }

  const heading = (slide: PptxGenJS.Slide, title: string | undefined, sub?: string) => {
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
  };

  const top = (sub?: string) => (sub ? 1.95 : 1.65);

  for (const sp of opts.slides) {
    const cover = COVER_LAYOUTS.includes(sp.layout);
    const slide = pres.addSlide({ masterName: cover ? 'COVER' : 'CONTENT' });
    if (sp.notes) {
      slide.addNotes(sp.notes);
    }

    const boxed = sp.items ?? [];
    const needItems = (min: number, max: number) => {
      if (boxed.length < min || boxed.length > max) {
        throw new Error(`Slide "${sp.title ?? sp.layout}": the ${sp.layout} layout needs ${min === max ? min : `${min} to ${max}`} items.`);
      }
    };

    const boxCtx = () => ({ s: slide, t: theme, y: top(sp.subtitle) });
    if (sp.layout === 'statement') {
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
    } else if (sp.layout === 'image_full' && sp.image) {
      // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
      slide.addImage({ data: `${sp.image.mime};base64,${sp.image.data.toString('base64')}`, x: 0, y: 0, w: W, h: H, sizing: { type: 'cover', w: W, h: H } });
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
    } else if (sp.layout === 'image_text' && sp.image) {
      slide.addImage({
        // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
        data: `${sp.image.mime};base64,${sp.image.data.toString('base64')}`,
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
    } else if (sp.layout === 'cards') {
      heading(slide, sp.title, sp.subtitle);
      needItems(2, 6);
      await cards(boxCtx(), boxed);
    } else if (sp.layout === 'process' || sp.layout === 'timeline') {
      heading(slide, sp.title, sp.subtitle);
      needItems(2, 6);
      await steps(boxCtx(), boxed, sp.layout === 'timeline');
    } else if (sp.layout === 'funnel') {
      heading(slide, sp.title, sp.subtitle);
      needItems(2, 6);
      await funnel(boxCtx(), boxed);
    } else if (sp.layout === 'matrix') {
      heading(slide, sp.title, sp.subtitle);
      needItems(4, 4);
      await matrix(boxCtx(), boxed, sp.xAxis, sp.yAxis);
    } else if (sp.layout === 'agenda') {
      heading(slide, sp.title, sp.subtitle);
      needItems(2, 7);
      await agenda(boxCtx(), boxed);
    } else if (sp.layout === 'diagram' && sp.nodes?.length) {
      heading(slide, sp.title, sp.subtitle);
      diagram(boxCtx(), sp.nodes, sp.edges ?? []);
    } else if (sp.layout === 'title' || sp.layout === 'closing') {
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
    } else if (sp.layout === 'section') {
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
    } else if (sp.layout === 'bullets') {
      heading(slide, sp.title, sp.subtitle);
      const lines = sp.bullets ?? [];
      const bodyTop = top(sp.subtitle);
      slide.addText(items(lines, theme, fitSize(lines, 30, 16, H - bodyTop - 0.9)), {
        x: MX + 0.25,
        y: bodyTop,
        w: CW - 0.25,
        h: H - bodyTop - 0.9,
        fontFace: theme.body,
        valign: 'top',
        fit: 'shrink'
      });
    } else if (sp.layout === 'two_column') {
      heading(slide, sp.title, sp.subtitle);
      const bodyTop = top(sp.subtitle);
      const colW = (CW - 0.5) / 2;
      (
        [
          [sp.leftTitle, sp.left ?? [], MX],
          [sp.rightTitle, sp.right ?? [], MX + colW + 0.5]
        ] as const
      ).forEach(([ct, lines, left]) => {
        slide.addShape('roundRect', {
          x: left,
          y: bodyTop,
          w: colW,
          h: H - bodyTop - 0.9,
          fill: { color: theme.panel },
          line: { color: theme.panel, width: 0 },
          rectRadius: 0.08
        });
        let cy = bodyTop + 0.2;
        if (ct) {
          slide.addText(ct, {
            x: left + 0.25,
            y: cy,
            w: colW - 0.5,
            h: 0.5,
            fontFace: theme.heading,
            fontSize: 22,
            bold: true,
            color: theme.accent,
            valign: 'middle'
          });
          cy += 0.6;
        }

        slide.addText(items(lines, theme, fitSize(lines, 24, 15, H - cy - 1.1)), {
          x: left + 0.25,
          y: cy,
          w: colW - 0.5,
          h: H - cy - 1.1,
          fontFace: theme.body,
          valign: 'top',
          fit: 'shrink'
        });
      });
    } else if (sp.layout === 'table') {
      heading(slide, sp.title, sp.subtitle);
      const rows = sp.rows ?? [];
      const bodyTop = top(sp.subtitle);
      const fs = tableFontSize(rows.length);
      const headerColor = theme.dark ? theme.bg : 'FFFFFF';
      const bandColor = (row: number) => (row % 2 ? theme.bg : theme.panel);
      const num = (cell: string) => /^[-+]?[\d.,%$€£]+[kKmMbB]?$/.test(cell.trim());
      slide.addTable(
        rows.map((row, ri) =>
          row.map((cell) => ({
            text: cell,
            options: {
              bold: ri === 0,
              color: ri === 0 ? headerColor : theme.text,
              fill: { color: ri === 0 ? theme.accent : bandColor(ri) },
              align: ri > 0 && num(cell) ? ('right' as const) : ('left' as const),
              fontFace: theme.body,
              fontSize: fs,
              valign: 'middle' as const,
              margin: [0.06, 0.12, 0.06, 0.12] as [number, number, number, number]
            }
          }))
        ),
        {
          x: MX,
          y: bodyTop,
          w: CW,
          border: { type: 'solid', pt: 0.5, color: theme.dark ? '2C3A50' : 'DDE2EA' },
          rowH: Math.min(0.8, (H - bodyTop - 1) / Math.max(rows.length, 1))
        }
      );
    } else if (sp.layout === 'chart' && sp.chart) {
      heading(slide, sp.title, sp.subtitle);
      const bodyTop = top(sp.subtitle);
      const chart = sorted(sp.chart);
      const plotH = H - bodyTop - 0.9 - (sp.callout ? 0.75 : 0);
      if (sp.callout) {
        const cy = bodyTop + plotH + 0.15;
        slide.addShape('rect', { x: MX, y: cy + 0.05, w: 0.08, h: 0.45, ...fill(theme.accent) });
        slide.addText(sp.callout, {
          x: MX + 0.2,
          y: cy,
          w: CW - 0.2,
          h: 0.55,
          fontFace: theme.body,
          fontSize: 18,
          bold: true,
          color: theme.text,
          valign: 'middle',
          fit: 'shrink'
        });
      }

      const side = sp.bullets?.length ? sp.bullets : null;
      const chartW = side ? CW * 0.62 : CW;
      if (side) {
        const sideLeft = MX + chartW + 0.3;
        const sideWidth = CW - chartW - 0.3;
        const size = fitSize(side, 20, 14, plotH - 0.4);
        // Only as tall as the text, centred on the chart.
        const needed = side.reduce((total, line) => total + Math.max(1, Math.ceil(line.length / 30)), 0) * (size / 72) * 1.5 + side.length * 0.12 + 0.4;
        const sideHeight = Math.min(plotH, needed);
        const py = bodyTop + (plotH - sideHeight) / 2;
        slide.addShape('roundRect', { x: sideLeft, y: py, w: sideWidth, h: sideHeight, ...fill(theme.panel), rectRadius: 0.08 });
        slide.addText(items(side, theme, size), {
          x: sideLeft + 0.2,
          y: py + 0.1,
          w: sideWidth - 0.4,
          h: sideHeight - 0.2,
          fontFace: theme.body,
          valign: 'middle',
          fit: 'shrink'
        });
      }

      const chartData = chart.series.map((se) => ({ name: se.name, labels: chart.labels, values: se.values }));
      const pie = chart.type === 'pie' || chart.type === 'doughnut';
      const type = (pres as unknown as { charts: Record<string, PptxGenJS.CHART_NAME> }).charts[CHART_SHAPES[chart.type] ?? 'DOUGHNUT'];
      slide.addChart(type, chartData, {
        x: MX,
        y: bodyTop,
        w: chartW,
        h: plotH,
        chartColors: chartColors(chart, theme),
        barDir: chart.type === 'bar' ? 'bar' : 'col',
        barGapWidthPct: 60,
        showLegend: pie || chart.series.length > 1,
        legendPos: 'b',
        legendFontSize: 12,
        legendColor: theme.muted,
        catAxisLabelColor: theme.muted,
        valAxisLabelColor: theme.muted,
        catAxisLabelFontSize: 12,
        valAxisLabelFontSize: 11,
        valGridLine: { color: theme.dark ? '2C3A50' : 'E3E7EE', size: 0.5 },
        catGridLine: { style: 'none' },
        showValue: pie || (chart.labels.length <= 8 && chart.series.length === 1),
        dataLabelColor: pie ? 'FFFFFF' : theme.text,
        dataLabelFontSize: 12,
        dataLabelPosition: pie ? undefined : 'outEnd',
        dataLabelFormatCode: numberFormat(
          chart.series.flatMap((se) => se.values),
          chart.prefix,
          chart.suffix
        ),
        valAxisLabelFormatCode: numberFormat(
          chart.series.flatMap((se) => se.values),
          chart.prefix,
          chart.suffix
        ),
        lineSize: 3,
        lineDataSymbolSize: 8
      } as PptxGenJS.IChartOpts);
    } else if (sp.layout === 'image' && sp.image) {
      heading(slide, sp.title, sp.subtitle);
      const bodyTop = top(sp.subtitle);
      const imageHeight = H - bodyTop - (sp.caption ? 1.4 : 0.9);
      slide.addImage({
        // oxlint-disable-next-line id-denylist -- `data` is a PptxGenJS option name
        data: `${sp.image.mime};base64,${sp.image.data.toString('base64')}`,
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
    } else if (sp.layout === 'kpi') {
      heading(slide, sp.title, sp.subtitle);
      const stats = (sp.stats ?? []).slice(0, 4);
      if (stats.length < 2) {
        throw new Error(`Slide "${sp.title ?? 'kpi'}": the kpi layout needs 2 to 4 stats.`);
      }

      const bodyTop = top(sp.subtitle) + 0.3;
      const gap = 0.35;
      const statWidth = (CW - gap * (stats.length - 1)) / stats.length;
      const statHeight = Math.min(3.4, H - bodyTop - 1.2);
      for (const [i, st] of stats.entries()) {
        const left = MX + i * (statWidth + gap);
        slide.addShape('roundRect', {
          x: left,
          y: bodyTop,
          w: statWidth,
          h: statHeight,
          fill: { color: theme.panel },
          line: { color: theme.panel, width: 0 },
          rectRadius: 0.08
        });
        if (st.icon) {
          await icon({ s: slide, t: theme, y: bodyTop }, st.icon, i % 2 ? theme.accent2 : theme.accent, left + 0.3, bodyTop + 0.25, 0.5);
        } else {
          slide.addShape('rect', { x: left + 0.3, y: bodyTop + 0.3, w: 0.6, h: 0.06, ...fill(i % 2 ? theme.accent2 : theme.accent) });
        }

        if (st.delta) {
          const down = st.delta.trim().startsWith('-');
          const color = down ? 'C0392B' : '1E8E5A';
          slide.addText(st.delta, {
            shape: 'roundRect',
            x: left + statWidth - 1.35,
            y: bodyTop + 0.25,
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

        slide.addText(st.value, {
          x: left + 0.2,
          y: bodyTop + 0.5,
          w: statWidth - 0.4,
          h: statHeight * 0.5,
          fontFace: theme.heading,
          fontSize: statFontSize(st.value),
          bold: true,
          color: theme.text,
          valign: 'middle',
          fit: 'shrink'
        });
        slide.addText(st.label, {
          x: left + 0.2,
          y: bodyTop + 0.5 + statHeight * 0.5,
          w: statWidth - 0.4,
          h: statHeight * 0.5 - 0.7,
          fontFace: theme.body,
          fontSize: 18,
          color: theme.muted,
          valign: 'top',
          fit: 'shrink'
        });
      }

      if (sp.caption) {
        slide.addText(sp.caption, { x: MX, y: bodyTop + statHeight + 0.25, w: CW, h: 0.5, fontFace: theme.body, fontSize: 16, color: theme.muted });
      }
    } else if (sp.layout === 'quote') {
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
    } else {
      const needs = neededBy(sp.layout);
      throw new Error(`Slide "${sp.title ?? sp.layout}": layout ${sp.layout} is missing what it needs (${needs}).`);
    }
  }

  const { zip } = await dropDanglingParts((await pres.write({ outputType: 'uint8array' })) as Uint8Array);
  await writeTheme(zip, theme, themeName);

  return (await zip.generateAsync({ type: outputType, compression: 'DEFLATE' })) as unknown as Buffer;
}

export const COVER_LAYOUTS: readonly Layout[] = ['title', 'section', 'closing', 'statement', 'image_full'];

/** The deck with manifest entries for missing parts dropped (see dropDanglingParts). */
export async function tidy(bytes: Uint8Array, outputType: 'nodebuffer' | 'arraybuffer' = 'nodebuffer'): Promise<Buffer> {
  const { zip } = await dropDanglingParts(bytes);

  return (await zip.generateAsync({ type: outputType, compression: 'DEFLATE' })) as unknown as Buffer;
}
