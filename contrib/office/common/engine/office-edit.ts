import { existsSync, readFileSync, statSync } from 'node:fs';
import type { CellWrite } from '../../../../src/shared/office';
import { type Theme } from './pptx-theme';
import { type Doc, type PptxDoc, type XlsxDoc, slideId, firstSheet } from './office-document';

/** Changing an open file. */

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

export function readImage(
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

/** The most matches the engine returns for one search. */
const MAX_MATCHES = 100;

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
    throw new Error('Excel cells are changed with office_xlsx_write.');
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
    throw new Error('office_pptx_edit works on PowerPoint files only.');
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

/** Writes single cells; a formula is given with its leading "=". */
export function writeCells(doc: Doc, sheet: string | undefined, cells: CellWrite[]): unknown {
  if (doc.format !== 'xlsx') {
    throw new Error('office_xlsx_write works on Excel files only.');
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
