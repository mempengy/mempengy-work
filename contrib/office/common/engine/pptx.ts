import PptxGenJS from 'pptxgenjs';
import { dropDanglingParts } from '../../../../src/feature-api/shared';
import { H, MX, W } from './pptx-layouts';
import { missingNeed, RENDERERS } from './pptx-slides';
import { definePlainTemplates, FONT } from './pptx-templates';
import { themeNamed, THEMES, writeTheme, type Brand, type Theme } from './pptx-theme';

export { THEMES, type Theme };
export { fitSize, numberFormat } from './pptx-text';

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

/** A deck with the masters every slide is drawn on, and nothing on it yet. */
function newDeck(title: string, theme: Theme): PptxGenJS {
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_WIDE';
  pres.title = title;
  pres.theme = { headFontFace: theme.heading, bodyFontFace: theme.body };
  definePlainTemplates(pres);
  pres.defineSlideMaster({
    title: 'CONTENT',
    background: { color: theme.bg },
    slideNumber: { x: W - MX - 0.6, y: H - 0.55, w: 0.6, h: 0.3, fontFace: theme.body, fontSize: 10, color: theme.muted, align: 'right' }
  });
  pres.defineSlideMaster({ title: 'COVER', background: { color: theme.dark ? theme.bg : theme.panel } });

  return pres;
}

async function addSlide(pres: PptxGenJS, theme: Theme, spec: SlideSpec): Promise<void> {
  const slide = pres.addSlide({ masterName: COVER_LAYOUTS.includes(spec.layout) ? 'COVER' : 'CONTENT' });
  if (spec.notes) {
    slide.addNotes(spec.notes);
  }

  const needs = missingNeed(spec);
  if (needs) {
    throw new Error(`Slide "${spec.title ?? spec.layout}": layout ${spec.layout} is missing what it needs (${needs}).`);
  }

  await RENDERERS[spec.layout]({ pres, slide, theme, spec });
}

/** A deck from slide specs. Layout, colour and type come from the theme, so the model supplies content only. */
export async function buildDeck(
  opts: { title?: string; theme?: string | Theme; themeName?: string; brand?: Brand; slides: SlideSpec[] },
  outputType: 'nodebuffer' | 'arraybuffer' = 'nodebuffer'
): Promise<Buffer> {
  const theme = typeof opts.theme === 'object' ? opts.theme : themeNamed(opts.theme, opts.brand);
  const themeName = opts.themeName ?? (typeof opts.theme === 'string' && opts.theme in THEMES ? opts.theme : 'clean');
  const pres = newDeck(opts.title ?? opts.slides[0]?.title ?? 'Presentation', theme);
  for (const spec of opts.slides) {
    await addSlide(pres, theme, spec);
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
