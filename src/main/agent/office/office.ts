import { existsSync, readFileSync, statSync } from 'node:fs';
import { z } from 'zod';
import { attachPptx, DocumentToolError, openDocument } from '@betteroffice/agents';
import { initWasm, openPresentation } from '@betteroffice/pptx-native';
import type { OfficeFormat } from '../../../shared/ipc';
import type { CellWrite, SlideSpot } from '../../../shared/office';
import { buildBlankDeck, buildDeck, LAYOUTS, THEMES, type SlideSpec, COVER_LAYOUTS } from './pptx';
import { lintDeck } from './deck-lint';
import { deckTheme, type Theme } from './pptx-theme';
import { checkLayout } from './deck-check';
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
function imageMime(path: string) {
  if (/\.png$/i.test(path)) {
    return 'image/png';
  }

  if (/\.jpe?g$/i.test(path)) {
    return 'image/jpeg';
  }

  return /\.gif$/i.test(path) ? 'image/gif' : null;
}

function readImage(
  resolveImage: (imagePath: string) => string,
  path: string,
  at: string,
  maxBytes: number
  // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
): { data: Buffer; mime: 'image/png' | 'image/jpeg' | 'image/gif' } {
  const img = resolveImage(path);
  const mime = imageMime(img);
  if (!mime) {
    throw new Error(`${at}: ${path} must be a png, jpg or gif picture.`);
  }

  if (!existsSync(img)) {
    throw new Error(`${at}: no picture at ${path}.`);
  }

  if (statSync(img).size > maxBytes) {
    throw new Error(`${path} is larger than ${Math.floor(maxBytes / 1_000_000)} MB.`);
  }

  // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
  return { data: readFileSync(img), mime };
}

/** A slide as the builder takes it: its picture read and its chart checked. `at` starts error messages. */
function toSpec({ image, ...rest }: DeckSlide, at: string, resolveImage: (imagePath: string) => string): SlideSpec {
  const spec: SlideSpec = { ...rest };
  if (image) {
    spec.image = readImage(resolveImage, image, at, 10_000_000);
  }

  if (rest.chart?.series.some((series) => series.values.length !== rest.chart!.labels.length)) {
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
  slideNumber: number,
  slide: DeckSlide,
  resolveImage: (imagePath: string) => string,
  redo: Redo = {}
): Promise<{ bytes: Uint8Array; theme: string; warnings: string[] }> {
  const spec = toSpec(slide, `Slide ${slideNumber}`, resolveImage);
  const { notes, ...content } = spec;
  const made = await replaceSlide(bytes, slideNumber, content, redo);
  const out = await withNotes(made.bytes, notes === undefined ? [] : [{ slide: slideNumber, text: notes }], resolveImage);
  const covers = new Set(COVER_LAYOUTS.includes(slide.layout) || slide.layout === 'quote' ? [slideNumber] : []);

  return {
    bytes: out,
    theme: made.theme,
    warnings: [...lintDeck([slide]).map((warning) => warning.replace(/^Slide 1\b/, `Slide ${slideNumber}`)), ...(await checkLayout(out, slideNumber, covers))]
  };
}

/** The bytes of a new file, and problems the agent should fix. `resolveImage` maps a workspace path to a safe absolute one. */
export async function createOffice(input: NewOffice, resolveImage: (imagePath: string) => string): Promise<{ bytes: Uint8Array; warnings: string[] }> {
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

  const covers = new Set(slides.flatMap((slide, i) => (COVER_LAYOUTS.includes(slide.layout) || slide.layout === 'quote' ? [i + 1] : [])));

  return { bytes, warnings: [...lintDeck(slides), ...(await checkLayout(bytes, undefined, covers))] };
}

/** The colours and fonts of a deck, for hand edits that name them. */
export async function themeOfDeck(bytes: Uint8Array): Promise<Theme> {
  const zip = await JSZip.loadAsync(bytes);
  const slides = await Promise.all(
    Object.keys(zip.files)
      .filter((path) => /^ppt\/slides\/[^/]+\.xml$/.test(path))
      .map((path) => zip.file(path)!.async('string'))
  );

  const { theme } = await deckTheme(zip, slides.join(''));

  return theme;
}

/** Most slides one contact sheet shows. */
const SHEET_MAX = 30;

/** All slides of a deck as numbered thumbnails in one picture. */
export async function contactSheet(bytes: Uint8Array): Promise<{ png: Uint8Array; shown: number; count: number }> {
  return withDocument(bytes, 'pptx', async (pptxDoc) => {
    const doc = pptxDoc as PptxDoc;
    const ids = slideIds(doc);
    if (!ids.length) {
      throw new Error('The deck has no slides.');
    }

    const shown = ids.slice(0, SHEET_MAX);
    const thumbs = [];
    for (const id of shown) {
      const { png } = await doc.preview(id, { scale: 0.3 });
      thumbs.push(await loadImage(Buffer.from(png)));
    }

    const cols = Math.min(3, shown.length);
    const gap = 12;
    const label = 22;
    const { width: thumbWidth, height: thumbHeight } = thumbs[0];
    const canvas = createCanvas(cols * (thumbWidth + gap) + gap, Math.ceil(shown.length / cols) * (thumbHeight + label + gap) + gap);
    const context = canvas.getContext('2d');
    context.fillStyle = '#8a8f98';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.font = 'bold 15px sans-serif';
    thumbs.forEach((img, i) => {
      const left = gap + (i % cols) * (thumbWidth + gap);
      const top = gap + Math.floor(i / cols) * (thumbHeight + label + gap);
      context.fillStyle = '#ffffff';
      context.fillText(`Slide ${i + 1}`, left, top + 15);
      context.drawImage(img, left, top + label);
    });

    return { png: await canvas.encode('png'), shown: shown.length, count: ids.length };
  });
}

/** Speaker notes on slides that were put together from parts. */
async function withNotes(bytes: Uint8Array, notes: { slide: number; text: string }[], resolveImage: (imagePath: string) => string): Promise<Uint8Array> {
  if (!notes.length) {
    return bytes;
  }

  return withDocument(bytes, 'pptx', async (doc) => {
    editDeck(
      doc,
      notes.map((note) => ({ op: 'set_notes', ...note })),
      resolveImage
    );

    return doc.export();
  });
}

// ---- opening files ----

/** Runs `fn` on the opened file and always closes it. */
export async function withDocument<TResult>(
  bytes: Uint8Array,
  format: OfficeFormat,
  fn: (doc: Awaited<ReturnType<typeof openDocument>>) => Promise<TResult> | TResult
): Promise<TResult> {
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
export async function withReplica<TResult>(
  seed: Uint8Array,
  state: Uint8Array,
  fn: (doc: Doc) => Promise<TResult> | TResult
): Promise<{ out: Uint8Array; result: TResult; update: Uint8Array; at?: SlideSpot }> {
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
    const old = before.slides.find((previousSlide) => previousSlide.id === slide.id);
    if (old && JSON.stringify(old) === JSON.stringify(slide)) {
      continue;
    }

    const shapes = new Map(old?.shapes.map((shape) => [shape.id, JSON.stringify(shape)]));
    const shape = slide.shapes.filter((shape) => shapes.get(shape.id) !== JSON.stringify(shape)).at(-1);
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
      const exported = await doc.exportMarkdown();

      return exported.ok ? stripAnchors(exported.content.markdown) : '';
    });
  } catch {
    return '';
  }
}

/** Errors from the SDK say what to do next; pass those on as they are. */
export const explain = (e: unknown): Error => {
  if (e instanceof DocumentToolError) {
    return new Error(`${e.message}${e.code ? ` (${e.code})` : ''}`);
  }

  return e instanceof Error ? e : new Error(String(e));
};

/** The most matches the engine returns for one search. */
const MAX_MATCHES = 100;
const MAX_JSON = 24_000;

/** JSON for the model, cut at a size that cannot flood its context. */
export function compact(value: unknown): string {
  const serialized = JSON.stringify(value);

  return serialized.length > MAX_JSON
    ? `${serialized.slice(0, MAX_JSON)}\n[Output cut at ${MAX_JSON} characters. Ask for a smaller range with offset and limit.]`
    : serialized;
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
    ids.push(...page.map((slide) => slide.id));
    if (page.length < 100) {
      break;
    }
  }

  return ids;
}

/** "Slide 2" as the user says it, to the engine's slide id. Numbers alone are ambiguous to the engine, so the id comes from the outline. */
export function slideId(doc: PptxDoc, slideNumber: number): string {
  const ids = slideIds(doc);
  if (!ids[slideNumber - 1]) {
    throw new Error(`There is no slide ${slideNumber}; the deck has ${ids.length}.`);
  }

  return ids[slideNumber - 1];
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

  return withDocument(bytes, 'pptx', async (pptxDoc) => {
    const doc = pptxDoc as PptxDoc;
    const ids = slideIds(doc);
    if (!ids[page - 1]) {
      throw new Error(`There is no slide ${page}; the deck has ${ids.length}.`);
    }

    const rendered = await doc.preview(ids[page - 1], { scale });

    return { ...rendered, page, pageCount: ids.length, warnings: rendered.warnings ?? [] };
  });
}

export interface OutlineArgs {
  offset?: number;
  limit?: number;
  sheet?: string;
}

/** The structure of the file: slides and shapes, Word paragraphs with refs, or sheets and their used ranges. */
export function outlineOf(doc: Doc, args: OutlineArgs): unknown {
  if (doc.format === 'pptx') {
    return { ...doc.overview(), outline: (doc as PptxDoc).outline({ offset: args.offset, limit: args.limit ?? 20, shapeLimit: 12 }) };
  }

  return { ...doc.overview(), outline: (doc as XlsxDoc).outline({ offset: args.offset, limit: args.limit, sheet: args.sheet }) };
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
export function readPart(doc: Doc, args: ReadArgs): unknown {
  if (doc.format === 'pptx') {
    const deck = doc as PptxDoc;
    if (!args.slide) {
      throw new Error('Say which slide to read (slide: 1-based number).');
    }

    return deck.readSlide({ slide: slideId(deck, args.slide) });
  }

  if (!args.range) {
    throw new Error('Say which cells to read (range like "A1:D20", and sheet if there are several).');
  }

  const workbook = doc as XlsxDoc;
  const sheet = args.sheet ?? workbook.outline({ limit: 1 }).items[0]?.name;

  return workbook.readCells({ sheet, range: args.range });
}

/** Literal search: where the text is, with some context. */
export function findIn(doc: Doc, query: string, limit = 20): unknown {
  const found = doc.grep({ query, limit } as never) as { matches: Record<string, unknown>[] };

  return { ...found, matches: found.matches.map(({ match: _match, ...match }) => match) };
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
    const deck = doc as PptxDoc;
    for (const e of edits) {
      const count = (deck.grep({ query: e.find, limit: MAX_MATCHES } as never) as { matches: { slide: number }[] }).matches.filter(
        (match) => !e.slide || match.slide === e.slide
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
      ...(e.slide ? { slide: slideId(deck, e.slide) } : {})
    }));
    const receipt = deck.edit({ version: deck.overview().version, edits: steps as never }) as { results: { replacements?: number }[] };
    receipt.results.forEach((result, i) => {
      replaced += result.replacements ?? 0;
      report.push(`"${edits[i].find}" → "${edits[i].replace}": ${result.replacements ?? 0}`);
    });

    return { replaced, report };
  }

  throw new Error('office_replace works on PowerPoint files only.');
}

const COLOR_NAMES = ['bg', 'panel', 'text', 'muted', 'accent', 'accent2'] as const;

/** The text style a role stands for in this deck. */
function textPreset(role: unknown, theme: Theme) {
  if (role === 'heading') {
    return { fontFamily: theme.heading, fontSizePt: 24, bold: true, color: 'text' };
  }

  if (role === 'body') {
    return { fontFamily: theme.body, fontSizePt: 16, color: 'text' };
  }

  return role === 'muted' ? { fontFamily: theme.body, fontSizePt: 13, color: 'muted' } : {};
}

/** Lets an edit name the deck's colours and fonts ("accent", "heading") where it would otherwise give a hex code or a font. */
function themed(edit: Record<string, unknown>, theme: Theme): void {
  const color = (value: unknown) => (COLOR_NAMES.includes(value as never) ? `#${theme[value as (typeof COLOR_NAMES)[number]]}` : value);
  if (edit.op === 'add_shape' && edit.fill !== undefined) {
    edit.fill = color(edit.fill);
  }

  if (edit.op !== 'add_text_box' || typeof edit.style !== 'object' || !edit.style) {
    return;
  }

  const { role, ...style } = edit.style as Record<string, unknown>;
  const preset = textPreset(role, theme);
  const out: Record<string, unknown> = { ...preset, ...style };
  if (out.color !== undefined) {
    out.color = color(out.color);
  }

  edit.style = out;
}

/** Structured PowerPoint edits (slides, shapes, notes, tables, comments): the engine's own batch, applied together or not at all. */
export function editDeck(doc: Doc, edits: unknown[], resolveImage: (imagePath: string) => string, theme?: Theme): unknown {
  if (doc.format !== 'pptx') {
    throw new Error('pptx_edit works on PowerPoint files only.');
  }

  const deck = doc as PptxDoc;
  // Slide numbers are what the agent sees; the engine wants ids.
  const fixed = edits.map((e, i) => {
    if (typeof e !== 'object' || e === null) {
      return e;
    }

    const operation = { ...(e as Record<string, unknown>) };
    if (theme) {
      themed(operation, theme);
    }

    for (const key of ['slide', 'after', 'before'] as const) {
      if (typeof operation[key] === 'number' && (key === 'slide' || operation.op === 'move_slide' || operation.op === 'duplicate_slide')) {
        operation[key] = slideId(deck, operation[key] as number);
      }
    }

    // The engine takes picture bytes only; reading them from a path is ours to do.
    if (operation.op === 'add_image_file') {
      const { path, ...shape } = operation;
      if (typeof path !== 'string') {
        throw new Error(`Edit ${i + 1}: add_image_file needs a path.`);
      }

      // 8 MiB is the engine's own limit on a picture.
      const { data: imageData, mime } = readImage(resolveImage, path, `Edit ${i + 1}`, 8 * 1024 * 1024);

      return { ...shape, op: 'add_image', contentType: mime, base64: imageData.toString('base64') };
    }

    return operation;
  });

  return deck.edit({ version: deck.overview().version, edits: fixed as never });
}

/** The sheet a write without a sheet name goes to. */
export const firstSheet = (doc: Doc): string => (doc as XlsxDoc).outline({ limit: 1 }).items[0]?.name;

/** Writes single cells; a formula is given with its leading "=". */
export function writeCells(doc: Doc, sheet: string | undefined, cells: CellWrite[]): unknown {
  if (doc.format !== 'xlsx') {
    throw new Error('xlsx_write works on Excel files only.');
  }

  const workbook = doc as XlsxDoc;
  const name = sheet ?? firstSheet(workbook);
  // Strings in `values` are literal text; a formula goes in its own matrix.
  const edits = cells.map((cell) =>
    cell.formula
      ? { range: cell.cell, formulas: [[cell.formula.startsWith('=') ? cell.formula : `=${cell.formula}`]] }
      : { range: cell.cell, values: [[cell.value ?? null]] }
  );

  return workbook.writeRanges({ version: workbook.overview().version, sheet: name, edits } as never);
}
