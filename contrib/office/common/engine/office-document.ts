import { openDocument } from '@betteroffice/agents';
import type { OfficeFormat } from '../../../../src/shared/ipc';

/** Opening a file, and naming its slides. */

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

// ---- reading ----

export type Doc = Awaited<ReturnType<typeof openDocument>>;

export type PptxDoc = Extract<Doc, { format: 'pptx' }>;

export type XlsxDoc = Extract<Doc, { format: 'xlsx' }>;

/** The engine's ids for every slide, in order. */
export function slideIds(doc: PptxDoc): string[] {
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

/** The sheet a write without a sheet name goes to. */
export const firstSheet = (doc: Doc): string => (doc as XlsxDoc).outline({ limit: 1 }).items[0]?.name;
