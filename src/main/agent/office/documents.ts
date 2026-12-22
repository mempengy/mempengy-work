import JSZip from 'jszip';
import { errorMessage } from '../../../shared/errors';

export type DocKind = 'pdf' | 'docx' | 'xlsx' | 'pptx';

export const MAX_FILE = 30_000_000;
const MAX_ENTRY = 60_000_000;

export function kindOf(path: string): DocKind | null {
  const m = /\.(pdf|docx|xlsx|pptx)$/i.exec(path);

  return m ? (m[1].toLowerCase() as DocKind) : null;
}

/** The character an XML numeric reference names, or null when the number is not a real code point (so it can be left as written). */
function codePointChar(n: number): string | null {
  return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : null;
}

const unxml = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (whole, h: string) => codePointChar(parseInt(h, 16)) ?? whole)
    .replace(/&#(\d+);/g, (whole, n: string) => codePointChar(Number(n)) ?? whole)
    .replace(/&amp;/g, '&');

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function entry(zip: JSZip, name: string): Promise<string | null> {
  const f = zip.file(name);
  if (!f) {
    return null;
  }

  const size = (f as any)._data?.uncompressedSize;
  if (typeof size === 'number' && size > MAX_ENTRY) {
    throw new Error(`${name} inside the file is too large to read.`);
  }

  return f.async('string');
}

const runs = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]);

/** The text of a Word file: headings as # lines, tables as rows with | between cells. */
async function docx(zip: JSZip): Promise<string> {
  const xml = await entry(zip, 'word/document.xml');
  if (xml === null) {
    throw new Error('This is not a Word file (no word/document.xml).');
  }

  const para = (p: string) => {
    const text = [...p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g)]
      .map((m) => (m[0].startsWith('<w:t>') || m[0].startsWith('<w:t ') ? unxml(m[1]) : m[0] === '<w:tab/>' ? '\t' : '\n'))
      .join('');
    const h = /<w:pStyle w:val="(?:Heading|heading)(\d)"/.exec(p);
    const li = /<w:numPr>/.test(p);

    return h ? `${'#'.repeat(Math.min(+h[1], 6))} ${text}` : li && text ? `- ${text}` : text.replace(/^•\t/, '- ');
  };

  const out: string[] = [];
  const body = xml.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, (t) => {
    const rows = runs(t, 'w:tr').map((r) =>
      runs(r, 'w:tc')
        .map((c) => runs(c, 'w:p').map(para).join(' ').trim())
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
    .map((p) => [...p.matchAll(A_T)].map((m) => unxml(m[1])).join(''))
    .filter(Boolean);

const bySlideNumber = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

async function pptx(zip: JSZip): Promise<string> {
  const slides = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort(bySlideNumber); // the filter made a fresh array, so sorting in place is safe
  if (!slides.length) {
    throw new Error('This is not a PowerPoint file (no slides).');
  }

  const texts = await Promise.all(
    slides.map(async (name) => {
      const [xml, notesXml] = await Promise.all([entry(zip, name), entry(zip, name.replace('slides/slide', 'notesSlides/notesSlide'))]);
      const lines = paragraphTexts(xml ?? '');
      const notes = notesXml ? paragraphTexts(notesXml).filter((l) => !/^\d+$/.test(l)) : []; // a notes page repeats the slide number

      return { lines, notes };
    })
  );

  return texts.map(({ lines, notes }, i) => `--- Slide ${i + 1} ---\n${lines.join('\n')}${notes.length ? `\n[Notes] ${notes.join(' ')}` : ''}`).join('\n\n');
}

const colIndex = (ref: string) => [...ref.replace(/\d+/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

async function xlsx(zip: JSZip): Promise<string> {
  const wb = await entry(zip, 'xl/workbook.xml');
  if (wb === null) {
    throw new Error('This is not an Excel file (no xl/workbook.xml).');
  }

  const shared = (await entry(zip, 'xl/sharedStrings.xml')) ?? '';
  const strings = runs(shared, 'si').map((si) => [...si.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unxml(m[1])).join(''));
  const rels = (await entry(zip, 'xl/_rels/workbook.xml.rels')) ?? '';
  const target = new Map(
    [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [/Id="([^"]+)"/.exec(m[0])?.[1] ?? '', /Target="([^"]+)"/.exec(m[0])?.[1] ?? ''] as const)
  );
  const sheets = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({
    name: unxml(/name="([^"]*)"/.exec(m[0])?.[1] ?? ''),
    rid: /r:id="([^"]+)"/.exec(m[0])?.[1] ?? ''
  }));
  const out: string[] = [];
  for (const [i, s] of sheets.entries()) {
    const t = target.get(s.rid) ?? `worksheets/sheet${i + 1}.xml`;
    const xml = await entry(zip, t.startsWith('/') ? t.slice(1) : `xl/${t}`);
    if (xml === null) {
      continue;
    }

    const rows: string[] = [];
    for (const r of runs(xml, 'row')) {
      const cells: string[] = [];
      for (const c of r.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = /r="([A-Z]+\d+)"/.exec(c[1])?.[1];
        const type = /t="(\w+)"/.exec(c[1])?.[1];
        const inner = c[2] ?? '';
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        const f = /<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/.exec(inner)?.[1];
        let val =
          type === 's' && v !== undefined ? (strings[+v] ?? '') : type === 'inlineStr' ? runs(inner, 't').map(unxml).join('') : v !== undefined ? unxml(v) : '';
        if (f && val !== '') {
          val += `  (=${unxml(f)})`;
        } else if (f) {
          val = `=${unxml(f)}`;
        }

        if (ref) {
          cells[colIndex(ref)] = val;
        }
      }

      if (cells.some((x) => x)) {
        rows.push(Array.from(cells, (x) => x ?? '').join('\t'));
      }

      if (rows.length >= 1000) {
        rows.push('[… more rows not shown]');
        break;
      }
    }

    out.push(`--- Sheet: ${s.name} ---\n${rows.join('\n')}`);
  }

  return out.join('\n\n');
}

async function pdf(buf: Buffer): Promise<string> {
  const { extractText: ex, getDocumentProxy } = await import('unpdf');
  const doc = await getDocumentProxy(new Uint8Array(buf));
  const { totalPages, text } = await ex(doc, { mergePages: false });
  const pages = (text as string[]).map((t, i) => `--- Page ${i + 1} of ${totalPages} ---\n${t.trim()}`).join('\n\n');

  return pages.replace(/---[^\n]*---\n\s*(?=---|$)/g, '') || '';
}

/** The text in a PDF or Office file. Throws a plain message the model can act on. */
export async function extractText(buf: Buffer, kind: DocKind): Promise<string> {
  if (buf.length > MAX_FILE) {
    throw new Error('That file is larger than 30 MB.');
  }

  try {
    if (kind === 'pdf') {
      const t = await pdf(buf);

      return t.trim() ? t : 'This PDF has no text layer. It may be a scan; its pages are images.';
    }

    const zip = await JSZip.loadAsync(buf);

    return kind === 'docx' ? await docx(zip) : kind === 'pptx' ? await pptx(zip) : await xlsx(zip);
  } catch (e) {
    const reason = errorMessage(e);
    if (/too large|not a /i.test(reason)) {
      throw e;
    }

    throw new Error(`Could not open this ${kind} file (${reason.slice(0, 120)}). It may be damaged or password protected.`);
  }
}

// ---------- writing ----------

const inline = (s: string) => {
  const parts: string[] = [];
  for (const tok of s.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/)) {
    if (!tok) {
      continue;
    }

    const b = /^\*\*([^*]+)\*\*$/.exec(tok);
    const i = /^\*([^*]+)\*$/.exec(tok);
    const c = /^`([^`]+)`$/.exec(tok);
    const t = b?.[1] ?? i?.[1] ?? c?.[1] ?? tok;
    const rpr = b ? '<w:rPr><w:b/></w:rPr>' : i ? '<w:rPr><w:i/></w:rPr>' : c ? '<w:rPr><w:rFonts w:ascii="Menlo" w:hAnsi="Menlo"/></w:rPr>' : '';
    parts.push(`<w:r>${rpr}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>`);
  }

  return parts.join('');
};

/** A Word file from Markdown: headings, paragraphs, bullet and numbered lines, tables, bold, italic and code. */
export async function writeDocx(markdown: string, outputType: 'nodebuffer' | 'uint8array' = 'nodebuffer'): Promise<Buffer> {
  const body: string[] = [];
  const lines = markdown.replace(/\r/g, '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const h = /^(#{1,6})\s+(.*)$/.exec(l);
    const li = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(l);
    if (!l.trim()) {
      continue;
    }

    if (l.trimStart().startsWith('|') && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? '')) {
      const rows: string[][] = [];
      let j = i;
      while (j < lines.length && lines[j].trimStart().startsWith('|')) {
        if (j !== i + 1) {
          rows.push(
            lines[j]
              .trim()
              .replace(/^\||\|$/g, '')
              .split('|')
              .map((c) => c.trim())
          );
        }

        j++;
      }

      const cell = (t: string, head: boolean) =>
        `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr><w:p>${head ? inline(`**${t.replace(/\*/g, '')}**`) : inline(t)}</w:p></w:tc>`;
      body.push(
        `<w:tbl><w:tblPr><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => `<w:${s} w:val="single" w:sz="4" w:color="999999"/>`).join('')}</w:tblBorders></w:tblPr>${rows.map((r, n) => `<w:tr>${r.map((c) => cell(c, n === 0)).join('')}</w:tr>`).join('')}</w:tbl><w:p/>`
      );
      i = j - 1;
    } else if (h) {
      body.push(`<w:p><w:pPr><w:pStyle w:val="Heading${Math.min(h[1].length, 3)}"/></w:pPr>${inline(h[2])}</w:p>`);
    } else if (li) {
      body.push(
        `<w:p><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:r><w:t xml:space="preserve">${/^\s*\d/.test(l) ? `${/^\s*(\d+)/.exec(l)![1]}.` : '•'}\t</w:t></w:r>${inline(li[1])}</w:p>`
      );
    } else {
      body.push(`<w:p>${inline(l.trim())}</w:p>`);
    }
  }

  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const head = (n: number, sz: number) =>
    `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="280" w:after="100"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${sz}"/></w:rPr></w:style>`;
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  );
  zip.file(
    'word/_rels/document.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'
  );
  zip.file(
    'word/styles.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${head(1, 36)}${head(2, 30)}${head(3, 26)}</w:styles>`
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`
  );

  return zip.generateAsync({ type: outputType as 'nodebuffer', compression: 'DEFLATE' });
}

export type Cell = string | number | boolean | null;
export interface Sheet {
  name: string;
  rows: Cell[][];
}

const colName = (i: number) => {
  let s = '';
  for (let rest = i + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    s = String.fromCharCode(65 + ((rest - 1) % 26)) + s;
  }

  return s;
};

/** An Excel file from rows. A text cell starting with = is a formula. The first row is a bold header. */
export async function writeXlsx(sheets: Sheet[]): Promise<Buffer> {
  if (!sheets.length) {
    throw new Error('Give at least one sheet.');
  }

  const names = sheets.map((s, i) => (s.name || `Sheet${i + 1}`).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
  if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) {
    throw new Error('Sheet names must be different.');
  }

  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
  );
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
  );
  zip.file(
    'xl/styles.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>'
  );
  sheets.forEach((s, si) => {
    const rows = s.rows
      .map((r, ri) => {
        const cells = r
          .map((v, ci) => {
            if (v === null || v === undefined || v === '') {
              return '';
            }

            const ref = colName(ci) + (ri + 1);
            const st = ri === 0 ? ' s="1"' : '';
            if (typeof v === 'number' && Number.isFinite(v)) {
              return `<c r="${ref}"${st}><v>${v}</v></c>`;
            }

            if (typeof v === 'boolean') {
              return `<c r="${ref}"${st} t="b"><v>${v ? 1 : 0}</v></c>`;
            }

            const t = String(v);
            if (t.startsWith('=') && t.length > 1) {
              return `<c r="${ref}"${st}><f>${esc(t.slice(1))}</f></c>`;
            }

            return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${esc(t)}</t></is></c>`;
          })
          .join('');

        return `<row r="${ri + 1}">${cells}</row>`;
      })
      .join('');
    const width = Math.max(0, ...s.rows.map((r) => r.length));
    const cols = Array.from(
      { length: width },
      (_, c) =>
        `<col min="${c + 1}" max="${c + 1}" width="${Math.min(60, Math.max(10, ...s.rows.slice(0, 200).map((r) => String(r[c] ?? '').length + 2)))}" customWidth="1"/>`
    ).join('');
    zip.file(
      `xl/worksheets/sheet${si + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${rows}</sheetData></worksheet>`
    );
  });

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
