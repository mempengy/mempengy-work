import { existsSync, readFileSync, statSync } from 'node:fs';
import { z } from 'zod';
import { attachPptx, DocumentToolError, openDocument } from '@betteroffice/agents';
import { initWasm, openPresentation } from '@betteroffice/pptx-native';
import type { OfficeFormat } from '../../../shared/ipc';
import type { CellWrite, SlideSpot } from '../../../shared/office';
import { buildBlankDeck, buildDeck, LAYOUTS, THEMES, type SlideSpec } from './pptx';
import { lintDeck } from './deck-lint';
import { deckTheme, type Theme } from './pptx-theme';
import { checkLayout } from './deck-check';
import { COVER_LAYOUTS } from './pptx';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import JSZip from 'jszip';
import { deckFromTemplate, replaceSlide, type Redo } from './pptx-replace';
import { ICON_NAMES } from './pptx-icons';
import { writeXlsx } from './documents';

/**
 * Excel and PowerPoint files as the agent works on them. Files are made by the generators we already had (they know our
 * slide layouts and themes) and read and changed by Better Office's agent SDK. Every function here takes the file's bytes and gives
 * bytes back: the store, not an open session, is the source of truth, so a call opens the file, does its work and closes it.
 */

// ---- making files ----

const itemSchema = z.object({
  title: z.string(),
  text: z.string().optional(),
  icon: z
    .string()
    .optional()
    .describe(`One of: ${ICON_NAMES.join(', ')}.`)
});

export const brandSchema = z.object({
  accent: z.string().optional().describe('Hex colour like "1F6F50".'),
  accent2: z.string().optional(),
  font: z.string().optional().describe('One font for headings and text. Use one that PowerPoint has.')
});

export const slideSchema = z.object({
  layout: z.enum(LAYOUTS),
  title: z.string().optional(),
  subtitle: z.string().optional(),
  bullets: z
    .array(z.string())
    .max(8)
    .optional()
    .describe('One line each. Start a line with two spaces for a sub-point. On a chart slide, up to 4 short takeaways shown beside the chart.'),
  leftTitle: z.string().optional(),
  left: z.array(z.string()).max(7).optional(),
  rightTitle: z.string().optional(),
  right: z.array(z.string()).max(7).optional(),
  rows: z.array(z.array(z.string())).max(16).optional(),
  chart: z
    .object({
      type: z.enum(['bar', 'column', 'line', 'pie', 'doughnut']),
      labels: z.array(z.string()).min(1).max(24),
      series: z
        .array(z.object({ name: z.string(), values: z.array(z.number()) }))
        .min(1)
        .max(6),
      highlight: z.string().optional().describe('A label to pick out; the rest turn grey.'),
      sort: z.enum(['asc', 'desc']).optional(),
      prefix: z.string().optional().describe('Before each number, like "$".'),
      suffix: z.string().optional().describe('After each number, like "%" or "M".')
    })
    .optional(),
  image: z.string().optional().describe('Path of a png/jpg/gif in the workspace.'),
  stats: z
    .array(z.object({ value: z.string(), label: z.string(), icon: z.string().optional(), delta: z.string().optional().describe('Change, like "+18%".') }))
    .min(2)
    .max(4)
    .optional()
    .describe('For kpi: big numbers like {value:"$4.2M", label:"Q3 revenue, +18% YoY"}.'),
  caption: z.string().optional(),
  quote: z.string().optional(),
  attribution: z.string().optional(),
  items: z
    .array(itemSchema)
    .min(2)
    .max(7)
    .optional()
    .describe(
      'For cards (2-6), process (2-6 steps), timeline (2-6, title = date), funnel (2-6 stages), matrix (exactly 4: top left, top right, bottom left, bottom right), agenda (2-7).'
    ),
  xAxis: z.string().optional(),
  yAxis: z.string().optional(),
  nodes: z
    .array(z.object({ id: z.string(), label: z.string() }))
    .min(2)
    .max(14)
    .optional()
    .describe('For diagram.'),
  edges: z
    .array(z.object({ from: z.string(), to: z.string(), label: z.string().optional() }))
    .max(20)
    .optional(),
  callout: z.string().optional().describe('For chart: the point of the chart in one line.'),
  notes: z.string().optional().describe('Speaker notes for this slide.')
});
export type DeckSlide = z.infer<typeof slideSchema>;

export const sheetSchema = z.object({ name: z.string(), rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))) });

export interface NewOffice {
  format: OfficeFormat;
  title: string;
  theme?: string;
  brand?: z.infer<typeof brandSchema>;
  /** Path of the user's own .pptx or .potx in the workspace, to build on. */
  template?: string;
  slides?: DeckSlide[];
  sheets?: z.infer<typeof sheetSchema>[];
}

/** A workspace picture's bytes. `at` says where it was asked for, to start error messages with. */
function readImage(
  resolveImage: (p: string) => string,
  path: string,
  at: string,
  maxBytes: number
): { data: Buffer; mime: 'image/png' | 'image/jpeg' | 'image/gif' } {
  const img = resolveImage(path);
  const mime = /\.png$/i.test(img) ? 'image/png' : /\.jpe?g$/i.test(img) ? 'image/jpeg' : /\.gif$/i.test(img) ? 'image/gif' : null;
  if (!mime) {
    throw new Error(`${at}: ${path} must be a png, jpg or gif picture.`);
  }

  if (!existsSync(img)) {
    throw new Error(`${at}: no picture at ${path}.`);
  }

  if (statSync(img).size > maxBytes) {
    throw new Error(`${path} is larger than ${Math.floor(maxBytes / 1_000_000)} MB.`);
  }

  return { data: readFileSync(img), mime };
}

/** A slide as the builder takes it: its picture read and its chart checked. `at` starts error messages. */
function toSpec({ image, ...rest }: DeckSlide, at: string, resolveImage: (p: string) => string): SlideSpec {
  const spec: SlideSpec = { ...rest };
  if (image) {
    spec.image = readImage(resolveImage, image, at, 10_000_000);
  }

  if (rest.chart?.series.some((x) => x.values.length !== rest.chart!.labels.length)) {
    throw new Error(`${at}: every chart series needs one value per label (${rest.chart.labels.length}).`);
  }

  return spec;
}

/**
 * A deck with one slide rendered again from a slide spec, in the deck's theme. Speaker notes given in the spec replace the old ones;
 * layout problems of the new slide come back as warnings.
 */
export async function redoSlide(
  bytes: Uint8Array,
  n: number,
  slide: DeckSlide,
  resolveImage: (p: string) => string,
  redo: Redo = {}
): Promise<{ bytes: Uint8Array; theme: string; warnings: string[] }> {
  const spec = toSpec(slide, `Slide ${n}`, resolveImage);
  const { notes, ...content } = spec;
  const made = await replaceSlide(bytes, n, content, redo);
  const out = await withNotes(made.bytes, notes === undefined ? [] : [{ slide: n, text: notes }], resolveImage);
  const covers = new Set(COVER_LAYOUTS.includes(slide.layout) || slide.layout === 'quote' ? [n] : []);

  return {
    bytes: out,
    theme: made.theme,
    warnings: [...lintDeck([slide]).map((w) => w.replace(/^Slide 1\b/, `Slide ${n}`)), ...(await checkLayout(out, n, covers))]
  };
}

/** The bytes of a new file, and problems the agent should fix. `resolveImage` maps a workspace path to a safe absolute one. */
export async function createOffice(input: NewOffice, resolveImage: (p: string) => string): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  if (input.format === 'xlsx') {
    if (!input.sheets?.length) {
      throw new Error('An Excel file needs sheets.');
    }

    return { bytes: new Uint8Array(await writeXlsx(input.sheets)), warnings: [] };
  }

  const slides = input.slides;
  if (!slides?.length) {
    throw new Error('A PowerPoint file needs slides.');
  }

  if (input.theme && !(input.theme in THEMES)) {
    throw new Error(`Unknown theme "${input.theme}". Themes: ${Object.keys(THEMES).join(', ')}.`);
  }

  const specs = slides.map((sl, i) => toSpec(sl, `Slide ${i + 1}${sl.title ? ` ("${sl.title}")` : ''}`, resolveImage));
  let bytes: Uint8Array;
  if (input.template) {
    const path = resolveImage(input.template);
    if (!/\.(pptx|potx)$/i.test(path)) {
      throw new Error(`${input.template} must be a .pptx or .potx file.`);
    }

    if (!existsSync(path)) {
      throw new Error(`No template at ${input.template}.`);
    }

    if (statSync(path).size > 40_000_000) {
      throw new Error(`${input.template} is larger than 40 MB.`);
    }

    bytes = await deckFromTemplate(readFileSync(path), specs);
    bytes = await withNotes(
      bytes,
      specs.flatMap((sp, i) => (sp.notes ? [{ slide: i + 1, text: sp.notes }] : [])),
      resolveImage
    );
  } else {
    bytes = new Uint8Array(await buildDeck({ title: input.title, theme: input.theme, brand: input.brand, slides: specs }));
  }

  const covers = new Set(slides.flatMap((s, i) => (COVER_LAYOUTS.includes(s.layout) || s.layout === 'quote' ? [i + 1] : [])));

  return { bytes, warnings: [...lintDeck(slides), ...(await checkLayout(bytes, undefined, covers))] };
}

/** The colours and fonts of a deck, for hand edits that name them. */
export async function themeOfDeck(bytes: Uint8Array): Promise<Theme> {
  const zip = await JSZip.loadAsync(bytes);
  const slides = await Promise.all(
    Object.keys(zip.files)
      .filter((p) => /^ppt\/slides\/[^/]+\.xml$/.test(p))
      .map((p) => zip.file(p)!.async('string'))
  );

  return (await deckTheme(zip, slides.join(''))).theme;
}

/** Most slides one contact sheet shows. */
const SHEET_MAX = 30;

/** All slides of a deck as numbered thumbnails in one picture. */
export async function contactSheet(bytes: Uint8Array): Promise<{ png: Uint8Array; shown: number; count: number }> {
  return withDocument(bytes, 'pptx', async (d) => {
    const doc = d as PptxDoc;
    const ids = slideIds(doc);
    if (!ids.length) {
      throw new Error('The deck has no slides.');
    }

    const shown = ids.slice(0, SHEET_MAX);
    const thumbs = [];
    for (const id of shown) {
      thumbs.push(await loadImage(Buffer.from((await doc.preview(id, { scale: 0.3 })).png)));
    }

    const cols = Math.min(3, shown.length);
    const gap = 12;
    const label = 22;
    const { width: w, height: h } = thumbs[0];
    const canvas = createCanvas(cols * (w + gap) + gap, Math.ceil(shown.length / cols) * (h + label + gap) + gap);
    const g = canvas.getContext('2d');
    g.fillStyle = '#8a8f98';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.font = 'bold 15px sans-serif';
    thumbs.forEach((img, i) => {
      const x = gap + (i % cols) * (w + gap);
      const y = gap + Math.floor(i / cols) * (h + label + gap);
      g.fillStyle = '#ffffff';
      g.fillText(`Slide ${i + 1}`, x, y + 15);
      g.drawImage(img, x, y + label);
    });

    return { png: await canvas.encode('png'), shown: shown.length, count: ids.length };
  });
}

/** Speaker notes on slides that were put together from parts. */
async function withNotes(bytes: Uint8Array, notes: { slide: number; text: string }[], resolveImage: (p: string) => string): Promise<Uint8Array> {
  if (!notes.length) {
    return bytes;
  }

  return withDocument(bytes, 'pptx', async (doc) => {
    editDeck(
      doc,
      notes.map((n) => ({ op: 'set_notes', ...n })),
      resolveImage
    );

    return doc.export();
  });
}

// ---- opening files ----

/** Runs `fn` on the opened file and always closes it. */
export async function withDocument<T>(
  bytes: Uint8Array,
  format: OfficeFormat,
  fn: (doc: Awaited<ReturnType<typeof openDocument>>) => Promise<T> | T
): Promise<T> {
  const doc = await openDocument(bytes, { format, name: `file.${format}` });
  try {
    return await fn(doc);
  } finally {
    doc.close();
  }
}

type Deck = ReturnType<ReturnType<typeof openPresentation>['snapshot']>;

/**
 * Runs `fn` on a copy of the presentation an editor has open, built from the file the editor opened (`seed`) and its current state.
 * `update` holds only what `fn` changed, for the editor to merge in, and `at` says where that was.
 */
export async function withReplica<T>(
  seed: Uint8Array,
  state: Uint8Array,
  fn: (doc: Doc) => Promise<T> | T
): Promise<{ out: Uint8Array; result: T; update: Uint8Array; at?: SlideSpot }> {
  await initWasm();
  const handle = openPresentation(seed, { initialUpdate: state });
  const doc = attachPptx(handle, { name: 'file.pptx' });
  try {
    const before = handle.encodeStateVector();
    const deck = handle.snapshot();
    const result = await fn(doc as Doc);

    return { out: await doc.export(), result, update: handle.encodeStateAsUpdate(before), at: changedSpot(deck, handle.snapshot()) };
  } finally {
    doc.close();
    handle.dispose();
  }
}

/** The last shape that is new or different, or else just the slide that changed. */
function changedSpot(before: Deck, after: Deck): SlideSpot | undefined {
  let spot: SlideSpot | undefined;
  for (const slide of after.slides) {
    const old = before.slides.find((s) => s.id === slide.id);
    if (old && JSON.stringify(old) === JSON.stringify(slide)) {
      continue;
    }

    const shapes = new Map(old?.shapes.map((s) => [s.id, JSON.stringify(s)]));
    const shape = slide.shapes.filter((s) => shapes.get(s.id) !== JSON.stringify(s)).at(-1);
    spot = { slideId: slide.id, ...(shape && { shapeId: shape.id }) };
  }

  return spot;
}

/** Position markers the engine puts in its Markdown so edits can be traced; they mean nothing to a reader. */
export const stripAnchors = (md: string): string =>
  md
    .replace(/<!-- (?:pptx|docx|xlsx)-[a-z]+(?::\d+|[^>]*)? -->\n?/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** A plain-text rendering of the file: what search, the artifact list and `artifact_read` show. Empty when the engine cannot read it. */
export async function textOf(bytes: Uint8Array, format: OfficeFormat): Promise<string> {
  try {
    return await withDocument(bytes, format, async (doc) => {
      const r = await doc.exportMarkdown();

      return r.ok ? stripAnchors(r.content.markdown) : '';
    });
  } catch {
    return '';
  }
}

/** Errors from the SDK say what to do next; pass those on as they are. */
export const explain = (e: unknown): Error =>
  e instanceof DocumentToolError ? new Error(`${e.message}${e.code ? ` (${e.code})` : ''}`) : e instanceof Error ? e : new Error(String(e));

/** The most matches the engine returns for one search. */
const MAX_MATCHES = 100;
const MAX_JSON = 24_000;

/** JSON for the model, cut at a size that cannot flood its context. */
export function compact(value: unknown): string {
  const s = JSON.stringify(value);

  return s.length > MAX_JSON ? `${s.slice(0, MAX_JSON)}\n[Output cut at ${MAX_JSON} characters. Ask for a smaller range with offset and limit.]` : s;
}

// ---- reading ----

export type Doc = Awaited<ReturnType<typeof openDocument>>;
type PptxDoc = Extract<Doc, { format: 'pptx' }>;
type XlsxDoc = Extract<Doc, { format: 'xlsx' }>;

/** An empty file of each kind, for the user's "new" menu. The deck has one empty title slide, so the editor has something to click into. */
export async function blankOffice(format: OfficeFormat): Promise<Uint8Array> {
  if (format === 'xlsx') {
    return writeXlsx([{ name: 'Sheet1', rows: [[]] }] as never);
  }

  return buildBlankDeck();
}

/** The engine's ids for every slide, in order. */
function slideIds(doc: PptxDoc): string[] {
  const ids: string[] = [];
  // The engine returns at most 100 slides a page.
  for (let offset = 0; ; offset += 100) {
    const page = doc.outline({ offset, limit: 100, shapeLimit: 1 }).slides;
    ids.push(...page.map((s) => s.id));
    if (page.length < 100) {
      break;
    }
  }

  return ids;
}

/** "Slide 2" as the user says it, to the engine's slide id. Numbers alone are ambiguous to the engine, so the id comes from the outline. */
export function slideId(doc: PptxDoc, n: number): string {
  const ids = slideIds(doc);
  if (!ids[n - 1]) {
    throw new Error(`There is no slide ${n}; the deck has ${ids.length}.`);
  }

  return ids[n - 1];
}

export interface Preview {
  png: Uint8Array;
  page: number;
  pageCount: number;
  width: number;
  height: number;
  warnings: string[];
}

/** A picture of one slide, 1-based, as the user would see it. Excel has no page view. */
export async function previewOf(bytes: Uint8Array, format: OfficeFormat, page: number, scale = 0.75): Promise<Preview> {
  if (format === 'xlsx') {
    throw new Error('Excel files have no page view. Use office_read with a range to see the cells.');
  }

  return withDocument(bytes, 'pptx', async (d) => {
    const doc = d as PptxDoc;
    const ids = slideIds(doc);
    if (!ids[page - 1]) {
      throw new Error(`There is no slide ${page}; the deck has ${ids.length}.`);
    }

    const r = await doc.preview(ids[page - 1], { scale });

    return { ...r, page, pageCount: ids.length, warnings: r.warnings ?? [] };
  });
}

export interface OutlineArgs {
  offset?: number;
  limit?: number;
  sheet?: string;
}

/** The structure of the file: slides and shapes, Word paragraphs with refs, or sheets and their used ranges. */
export function outlineOf(doc: Doc, a: OutlineArgs): unknown {
  if (doc.format === 'pptx') {
    return { ...doc.overview(), outline: (doc as PptxDoc).outline({ offset: a.offset, limit: a.limit ?? 20, shapeLimit: 12 }) };
  }

  return { ...doc.overview(), outline: (doc as XlsxDoc).outline({ offset: a.offset, limit: a.limit, sheet: a.sheet }) };
}

export interface ReadArgs {
  slide?: number;
  ref?: string;
  sheet?: string;
  range?: string;
  start?: number;
  length?: number;
}

/** One part of the file in detail: a slide with its shapes and runs, a Word paragraph, or a block of cells. */
export function readPart(doc: Doc, a: ReadArgs): unknown {
  if (doc.format === 'pptx') {
    const d = doc as PptxDoc;
    if (!a.slide) {
      throw new Error('Say which slide to read (slide: 1-based number).');
    }

    return d.readSlide({ slide: slideId(d, a.slide) });
  }

  if (!a.range) {
    throw new Error('Say which cells to read (range like "A1:D20", and sheet if there are several).');
  }

  const d = doc as XlsxDoc;
  const sheet = a.sheet ?? d.outline({ limit: 1 }).items[0]?.name;

  return d.readCells({ sheet, range: a.range });
}

/** Literal search: where the text is, with some context. */
export function findIn(doc: Doc, query: string, limit = 20): unknown {
  const r = doc.grep({ query, limit } as never) as { matches: Record<string, unknown>[] };

  return { ...r, matches: r.matches.map(({ match: _match, ...m }) => m) };
}

// ---- changing ----

export interface Replacement {
  find: string;
  replace: string;
  slide?: number;
  all?: boolean;
}

/**
 * Exact text replacements. The engine's find and replace.
 * A phrase that occurs more than once is refused unless `all`, so a vague phrase cannot change the wrong place.
 */
export async function replaceText(doc: Doc, edits: Replacement[]): Promise<{ replaced: number; report: string[] }> {
  if (doc.format === 'xlsx') {
    throw new Error('Excel cells are changed with xlsx_write.');
  }

  const report: string[] = [];
  let replaced = 0;
  if (doc.format === 'pptx') {
    const d = doc as PptxDoc;
    for (const e of edits) {
      const count = (d.grep({ query: e.find, limit: MAX_MATCHES } as never) as { matches: { slide: number }[] }).matches.filter(
        (m) => !e.slide || m.slide === e.slide
      ).length;
      if (count === 0) {
        throw new Error(`"${e.find}" was not found${e.slide ? ` on slide ${e.slide}` : ''}. Use office_find to see the exact text.`);
      }

      if (count > 1 && !e.all) {
        throw new Error(
          `"${e.find}" occurs ${count} times${e.slide ? ` on slide ${e.slide}` : ''}. Add more of the surrounding text, give a slide, or set all: true.`
        );
      }
    }

    const steps = edits.map((e) => ({
      op: 'find_replace' as const,
      query: e.find,
      replacement: e.replace,
      caseSensitive: true,
      ...(e.slide ? { slide: slideId(d, e.slide) } : {})
    }));
    const receipt = d.edit({ version: d.overview().version, edits: steps as never }) as { results: { replacements?: number }[] };
    receipt.results.forEach((r, i) => {
      replaced += r.replacements ?? 0;
      report.push(`"${edits[i].find}" → "${edits[i].replace}": ${r.replacements ?? 0}`);
    });

    return { replaced, report };
  }

  throw new Error('office_replace works on PowerPoint files only.');
}

const COLOR_NAMES = ['bg', 'panel', 'text', 'muted', 'accent', 'accent2'] as const;

/** Lets an edit name the deck's colours and fonts ("accent", "heading") where it would otherwise give a hex code or a font. */
function themed(edit: Record<string, unknown>, t: Theme): void {
  const color = (v: unknown) => (COLOR_NAMES.includes(v as never) ? `#${t[v as (typeof COLOR_NAMES)[number]]}` : v);
  if (edit.op === 'add_shape' && edit.fill !== undefined) {
    edit.fill = color(edit.fill);
  }

  if (edit.op !== 'add_text_box' || typeof edit.style !== 'object' || !edit.style) {
    return;
  }

  const { role, ...style } = edit.style as Record<string, unknown>;
  const preset =
    role === 'heading'
      ? { fontFamily: t.heading, fontSizePt: 24, bold: true, color: 'text' }
      : role === 'body'
        ? { fontFamily: t.body, fontSizePt: 16, color: 'text' }
        : role === 'muted'
          ? { fontFamily: t.body, fontSizePt: 13, color: 'muted' }
          : {};
  const out: Record<string, unknown> = { ...preset, ...style };
  if (out.color !== undefined) {
    out.color = color(out.color);
  }

  edit.style = out;
}

/** Structured PowerPoint edits (slides, shapes, notes, tables, comments): the engine's own batch, applied together or not at all. */
export function editDeck(doc: Doc, edits: unknown[], resolveImage: (p: string) => string, theme?: Theme): unknown {
  if (doc.format !== 'pptx') {
    throw new Error('pptx_edit works on PowerPoint files only.');
  }

  const d = doc as PptxDoc;
  // Slide numbers are what the agent sees; the engine wants ids.
  const fixed = edits.map((e, i) => {
    if (typeof e !== 'object' || e === null) {
      return e;
    }

    const o = { ...(e as Record<string, unknown>) };
    if (theme) {
      themed(o, theme);
    }

    for (const k of ['slide', 'after', 'before'] as const) {
      if (typeof o[k] === 'number' && (k === 'slide' || o.op === 'move_slide' || o.op === 'duplicate_slide')) {
        o[k] = slideId(d, o[k] as number);
      }
    }

    // The engine takes picture bytes only; reading them from a path is ours to do.
    if (o.op === 'add_image_file') {
      const { path, ...shape } = o;
      if (typeof path !== 'string') {
        throw new Error(`Edit ${i + 1}: add_image_file needs a path.`);
      }

      // 8 MiB is the engine's own limit on a picture.
      const { data, mime } = readImage(resolveImage, path, `Edit ${i + 1}`, 8 * 1024 * 1024);

      return { ...shape, op: 'add_image', contentType: mime, base64: data.toString('base64') };
    }

    return o;
  });

  return d.edit({ version: d.overview().version, edits: fixed as never });
}

/** The sheet a write without a sheet name goes to. */
export const firstSheet = (doc: Doc): string => (doc as XlsxDoc).outline({ limit: 1 }).items[0]?.name;

/** Writes single cells; a formula is given with its leading "=". */
export function writeCells(doc: Doc, sheet: string | undefined, cells: CellWrite[]): unknown {
  if (doc.format !== 'xlsx') {
    throw new Error('xlsx_write works on Excel files only.');
  }

  const d = doc as XlsxDoc;
  const name = sheet ?? firstSheet(d);
  // Strings in `values` are literal text; a formula goes in its own matrix.
  const edits = cells.map((c) =>
    c.formula ? { range: c.cell, formulas: [[c.formula.startsWith('=') ? c.formula : `=${c.formula}`]] } : { range: c.cell, values: [[c.value ?? null]] }
  );

  return d.writeRanges({ version: d.overview().version, sheet: name, edits } as never);
}
