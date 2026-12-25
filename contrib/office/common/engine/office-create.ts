import { existsSync, readFileSync, statSync } from 'node:fs';
import { buildDeck, THEMES, type SlideSpec, COVER_LAYOUTS } from './pptx';
import { lintDeck } from './deck-lint';
import { checkLayout } from './deck-check';
import { deckFromTemplate, replaceSlide, type Redo } from './pptx-replace';
import { writeXlsx } from '../../../../src/main/agent/office/documents';
import { type DeckSlide, type NewOffice } from './office-schema';
import { withDocument } from './office-document';
import { readImage, editDeck } from './office-edit';

/** Making files, and rendering one slide of a deck again. */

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
  { resolveImage, redo = {} }: { resolveImage: (imagePath: string) => string; redo?: Redo }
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
