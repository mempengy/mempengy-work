import JSZip from 'jszip';
import { errorMessage } from '../../../shared/errors';

export type DocKind = 'pdf' | 'docx' | 'xlsx' | 'pptx';

export const MAX_FILE = 30_000_000;
const MAX_ENTRY = 60_000_000;

export function kindOf(path: string): DocKind | null {
  const match = /\.(pdf|docx|xlsx|pptx)$/i.exec(path);

  return match ? (match[1].toLowerCase() as DocKind) : null;
}

/** The character an XML numeric reference names, or null when the number is not a real code point (so it can be left as written). */
function codePointChar(codePoint: number): string | null {
  return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : null;
}

const unxml = (text: string) =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (whole, hex: string) => codePointChar(parseInt(hex, 16)) ?? whole)
    .replace(/&#(\d+);/g, (whole, digits: string) => codePointChar(Number(digits)) ?? whole)
    .replace(/&amp;/g, '&');

async function entry(zip: JSZip, name: string): Promise<string | null> {
  const file = zip.file(name);
  if (!file) {
    return null;
  }

  const size = (file as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
  if (typeof size === 'number' && size > MAX_ENTRY) {
    throw new Error(`${name} inside the file is too large to read.`);
  }

  return file.async('string');
}

const runs = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'))].map((match) => match[1]);

/** The text of a Word file: headings as # lines, tables as rows with | between cells. */
async function docx(zip: JSZip): Promise<string> {
  const xml = await entry(zip, 'word/document.xml');
  if (xml === null) {
    throw new Error('This is not a Word file (no word/document.xml).');
  }

  const para = (paragraph: string) => {
    const text = [...paragraph.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g)]
      .map((match) => {
        if (match[0].startsWith('<w:t>') || match[0].startsWith('<w:t ')) {
          return unxml(match[1]);
        }

        return match[0] === '<w:tab/>' ? '\t' : '\n';
      })
      .join('');
    const heading = /<w:pStyle w:val="(?:Heading|heading)(\d)"/.exec(paragraph);
    const li = /<w:numPr>/.test(paragraph);

    if (heading) {
      return `${'#'.repeat(Math.min(+heading[1], 6))} ${text}`;
    }

    return li && text ? `- ${text}` : text.replace(/^•\t/, '- ');
  };

  const out: string[] = [];
  const body = xml.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, (table) => {
    const rows = runs(table, 'w:tr').map((row) =>
      runs(row, 'w:tc')
        .map((cell) => runs(cell, 'w:p').map(para).join(' ').trim())
        .join(' | ')
    );

    return `<w:p><w:r><w:t>\u0000TABLE${out.push(rows.join('\n')) - 1}</w:t></w:r></w:p>`;
  });

  return runs(body, 'w:p')
    .map(para)
    .join('\n')
    .replace(/\u0000TABLE(\d+)/g, (_, i) => out[+i])
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const A_T = /<a:t>([\s\S]*?)<\/a:t>/g;

/** The text of each paragraph (`a:p`) in a slide or notes page, empty paragraphs dropped. */
const paragraphTexts = (xml: string): string[] =>
  runs(xml, 'a:p')
    .map((paragraph) => [...paragraph.matchAll(A_T)].map((match) => unxml(match[1])).join(''))
    .filter(Boolean);

const bySlideNumber = (first: string, second: string) => first.localeCompare(second, undefined, { numeric: true });

async function pptx(zip: JSZip): Promise<string> {
  const slides = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort(bySlideNumber); // the filter made a fresh array, so sorting in place is safe
  if (!slides.length) {
    throw new Error('This is not a PowerPoint file (no slides).');
  }

  const texts = await Promise.all(
    slides.map(async (name) => {
      const [xml, notesXml] = await Promise.all([entry(zip, name), entry(zip, name.replace('slides/slide', 'notesSlides/notesSlide'))]);
      const lines = paragraphTexts(xml ?? '');
      const notes = notesXml ? paragraphTexts(notesXml).filter((line) => !/^\d+$/.test(line)) : []; // a notes page repeats the slide number

      return { lines, notes };
    })
  );

  return texts.map(({ lines, notes }, i) => `--- Slide ${i + 1} ---\n${lines.join('\n')}${notes.length ? `\n[Notes] ${notes.join(' ')}` : ''}`).join('\n\n');
}

const colIndex = (ref: string) => [...ref.replace(/\d+/g, '')].reduce((column, letter) => column * 26 + letter.charCodeAt(0) - 64, 0) - 1;

/** What a sheet cell shows, from its type and cached value. */
function cellText(type: string | undefined, cached: string | undefined, inner: string, strings: string[]): string {
  if (type === 's' && cached !== undefined) {
    return strings[+cached] ?? '';
  }

  if (type === 'inlineStr') {
    return runs(inner, 't').map(unxml).join('');
  }

  return cached !== undefined ? unxml(cached) : '';
}

/** The workbook's sheets in order, each with the path of its part inside the file. */
async function sheetParts(zip: JSZip, workbook: string): Promise<{ name: string; path: string }[]> {
  const rels = (await entry(zip, 'xl/_rels/workbook.xml.rels')) ?? '';
  const target = new Map(
    [...rels.matchAll(/<Relationship\b[^>]*>/g)].map(
      (match) => [/Id="([^"]+)"/.exec(match[0])?.[1] ?? '', /Target="([^"]+)"/.exec(match[0])?.[1] ?? ''] as const
    )
  );

  return [...workbook.matchAll(/<sheet\b[^>]*>/g)].map((match, i) => {
    const path = target.get(/r:id="([^"]+)"/.exec(match[0])?.[1] ?? '') ?? `worksheets/sheet${i + 1}.xml`;

    return { name: unxml(/name="([^"]*)"/.exec(match[0])?.[1] ?? ''), path: path.startsWith('/') ? path.slice(1) : `xl/${path}` };
  });
}

/** One `<c>` element: where it is, and what it shows with its formula beside it. */
function readCell(attributes: string, inner: string, strings: string[]) {
  const ref = /r="([A-Z]+\d+)"/.exec(attributes)?.[1];
  const type = /t="(\w+)"/.exec(attributes)?.[1];
  const cached = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
  const formula = /<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/.exec(inner)?.[1];
  let display = cellText(type, cached, inner, strings);
  if (formula && display !== '') {
    display += `  (=${unxml(formula)})`;
  } else if (formula) {
    display = `=${unxml(formula)}`;
  }

  return { ref, display };
}

function rowCells(row: string, strings: string[]): string[] {
  const cells: string[] = [];
  for (const match of row.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const { ref, display } = readCell(match[1], match[2] ?? '', strings);
    if (ref) {
      cells[colIndex(ref)] = display;
    }
  }

  return cells;
}

/** A sheet's rows with something in them, tab-separated; very long sheets are cut off. */
function sheetRows(xml: string, strings: string[]): string[] {
  const rows: string[] = [];
  for (const row of runs(xml, 'row')) {
    const cells = rowCells(row, strings);
    if (cells.some((cell) => cell)) {
      rows.push(Array.from(cells, (cell) => cell ?? '').join('\t'));
    }

    if (rows.length >= 1000) {
      rows.push('[… more rows not shown]');
      break;
    }
  }

  return rows;
}

async function xlsx(zip: JSZip): Promise<string> {
  const wb = await entry(zip, 'xl/workbook.xml');
  if (wb === null) {
    throw new Error('This is not an Excel file (no xl/workbook.xml).');
  }

  const shared = (await entry(zip, 'xl/sharedStrings.xml')) ?? '';
  const strings = runs(shared, 'si').map((si) => [...si.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((match) => unxml(match[1])).join(''));
  const out: string[] = [];
  for (const sheet of await sheetParts(zip, wb)) {
    const xml = await entry(zip, sheet.path);
    if (xml === null) {
      continue;
    }

    out.push(`--- Sheet: ${sheet.name} ---\n${sheetRows(xml, strings).join('\n')}`);
  }

  return out.join('\n\n');
}

async function pdf(buf: Buffer): Promise<string> {
  const { extractText: ex, getDocumentProxy } = await import('unpdf');
  const doc = await getDocumentProxy(new Uint8Array(buf));
  const { totalPages, text } = await ex(doc, { mergePages: false });
  const pages = (text as string[]).map((pageText, i) => `--- Page ${i + 1} of ${totalPages} ---\n${pageText.trim()}`).join('\n\n');

  return pages.replace(/---[^\n]*---\n\s*(?=---|$)/g, '') || '';
}

/** The text in a PDF or Office file. Throws a plain message the model can act on. */
export async function extractText(buf: Buffer, kind: DocKind): Promise<string> {
  if (buf.length > MAX_FILE) {
    throw new Error('That file is larger than 30 MB.');
  }

  try {
    if (kind === 'pdf') {
      const extracted = await pdf(buf);

      return extracted.trim() ? extracted : 'This PDF has no text layer. It may be a scan; its pages are images.';
    }

    const zip = await JSZip.loadAsync(buf);

    if (kind === 'docx') {
      return await docx(zip);
    }

    return kind === 'pptx' ? await pptx(zip) : await xlsx(zip);
  } catch (e) {
    const reason = errorMessage(e);
    if (/too large|not a /i.test(reason)) {
      throw e;
    }

    throw new Error(`Could not open this ${kind} file (${reason.slice(0, 120)}). It may be damaged or password protected.`);
  }
}

export { writeDocx } from './docx-writer';
export { writeXlsx, type Cell, type Sheet } from './xlsx-writer';
