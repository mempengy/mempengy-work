import { attachPptx, DocumentToolError } from '@betteroffice/agents';
import { initWasm, openPresentation } from '@betteroffice/pptx-native';
import { theme } from '../../../../src/themes/active';
import type { OfficeFormat } from '../../../../src/shared/ipc';
import type { SlideSpot } from '../../../../src/shared/office';
import { buildBlankDeck } from './pptx';
import { deckTheme, type Theme } from './pptx-theme';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import JSZip from 'jszip';
import { writeXlsx } from '../../../../src/main/agent/office/documents';
import { withDocument, type Doc, type PptxDoc, type XlsxDoc, slideIds, slideId } from './office-document';

export { brandSchema, slideSchema, type DeckSlide, sheetSchema, type NewOffice } from './office-schema';
export { redoSlide, createOffice } from './office-create';
export { withDocument, type Doc, slideId, firstSheet } from './office-document';
export { type Replacement, replaceText, editDeck, writeCells } from './office-edit';

/**
 * Excel and PowerPoint files as the agent works on them. Files are made by the generators we already had (they know our
 * slide layouts and themes) and read and changed by Better Office's agent SDK. Every function here takes the file's bytes and gives
 * bytes back: the store, not an open session, is the source of truth, so a call opens the file, does its work and closes it.
 */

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

/** The picture of a slide with a comment's puck on it, so that what it points at can be seen. */
export async function withPuck(preview: Preview, at: { x: number; y: number }, label: string): Promise<Uint8Array> {
  const slide = await loadImage(Buffer.from(preview.png));
  const canvas = createCanvas(slide.width, slide.height);
  const context = canvas.getContext('2d');
  context.drawImage(slide, 0, 0);
  const radius = Math.max(12, Math.round(slide.width / 70));
  const left = at.x * slide.width;
  const bottom = at.y * slide.height;
  // A drop whose square corner is the spot.
  context.beginPath();
  context.arc(left + radius, bottom - radius, radius, Math.PI, Math.PI / 2);
  context.lineTo(left, bottom);
  context.closePath();
  context.fillStyle = theme.colors.pin.fill;
  context.strokeStyle = theme.colors.pin.ink;
  context.lineWidth = 3;
  context.stroke();
  context.fill();
  context.fillStyle = theme.colors.pin.ink;
  context.font = `bold ${radius}px sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(label, left + radius, bottom - radius);

  return canvas.toBuffer('image/png');
}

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

/** Each slide of a deck as text, its shapes and formatting included, to see which ones a change touched. */
export async function slideContents(bytes: Uint8Array): Promise<string[]> {
  const text = await textOf(bytes, 'pptx');
  const count = text.match(/^## Slide \d+/gm)?.length ?? 0;
  // A slide is read with a mark of the whole file's state, which every change moves.
  const withoutVersion = (key: string, value: unknown) => (key === 'version' ? undefined : value);

  return withDocument(bytes, 'pptx', (doc) => Array.from({ length: count }, (_, i) => JSON.stringify(readPart(doc, { slide: i + 1 }), withoutVersion)));
}

/** Errors from the SDK say what to do next; pass those on as they are. */
export const explain = (e: unknown): Error => {
  if (e instanceof DocumentToolError) {
    return new Error(`${e.message}${e.code ? ` (${e.code})` : ''}`);
  }

  return e instanceof Error ? e : new Error(String(e));
};

const MAX_JSON = 24_000;

/** JSON for the model, cut at a size that cannot flood its context. */
export function compact(value: unknown): string {
  const serialized = JSON.stringify(value);

  return serialized.length > MAX_JSON
    ? `${serialized.slice(0, MAX_JSON)}\n[Output cut at ${MAX_JSON} characters. Ask for a smaller range with offset and limit.]`
    : serialized;
}

/** An empty file of each kind, for the user's "new" menu. The deck has one empty title slide, so the editor has something to click into. */
export async function blankOffice(format: OfficeFormat): Promise<Uint8Array> {
  if (format === 'xlsx') {
    return writeXlsx([{ name: 'Sheet1', rows: [[]] }] as never);
  }

  return buildBlankDeck();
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

/** Every slide of a deck as a picture, in order, for taking the deck out as a PDF. */
export async function slidePictures(bytes: Uint8Array, scale = 1.5): Promise<{ png: Uint8Array; width: number; height: number }[]> {
  return withDocument(bytes, 'pptx', async (pptxDoc) => {
    const doc = pptxDoc as PptxDoc;
    const pictures = [];
    for (const id of slideIds(doc)) {
      const { png, width, height } = await doc.preview(id, { scale });
      pictures.push({ png, width, height });
    }

    return pictures;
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
