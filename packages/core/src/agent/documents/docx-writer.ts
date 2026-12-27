import JSZip from 'jszip';
import { esc } from './xml-escape';

const inline = (text: string) => {
  const parts: string[] = [];
  for (const tok of text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/)) {
    if (!tok) {
      continue;
    }

    const bold = /^\*\*([^*]+)\*\*$/.exec(tok);
    const italic = /^\*([^*]+)\*$/.exec(tok);
    const code = /^`([^`]+)`$/.exec(tok);
    const plain = bold?.[1] ?? italic?.[1] ?? code?.[1] ?? tok;
    let rpr = '';
    if (bold) {
      rpr = '<w:rPr><w:b/></w:rPr>';
    } else if (italic) {
      rpr = '<w:rPr><w:i/></w:rPr>';
    } else if (code) {
      rpr = '<w:rPr><w:rFonts w:ascii="Menlo" w:hAnsi="Menlo"/></w:rPr>';
    }

    parts.push(`<w:r>${rpr}<w:t xml:space="preserve">${esc(plain)}</w:t></w:r>`);
  }

  return parts.join('');
};

const isTableStart = (lines: string[], i: number) => lines[i].trimStart().startsWith('|') && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? '');

/** The table that begins at `start`, and the index of its last line. */
function table(lines: string[], start: number): { xml: string; end: number } {
  const rows: string[][] = [];
  let j = start;
  while (j < lines.length && lines[j].trimStart().startsWith('|')) {
    if (j !== start + 1) {
      rows.push(
        lines[j]
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((cell) => cell.trim())
      );
    }

    j++;
  }

  const cell = (text: string, head: boolean) =>
    `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr><w:p>${head ? inline(`**${text.replace(/\*/g, '')}**`) : inline(text)}</w:p></w:tc>`;
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((side) => `<w:${side} w:val="single" w:sz="4" w:color="999999"/>`).join('');
  const body = rows.map((row, rowIndex) => `<w:tr>${row.map((cellText) => cell(cellText, rowIndex === 0)).join('')}</w:tr>`).join('');

  return { xml: `<w:tbl><w:tblPr><w:tblBorders>${borders}</w:tblBorders></w:tblPr>${body}</w:tbl><w:p/>`, end: j - 1 };
}

/** One line of Markdown that is not part of a table. */
function paragraph(line: string): string {
  const heading = /^(#{1,6})\s+(.*)$/.exec(line);
  if (heading) {
    return `<w:p><w:pPr><w:pStyle w:val="Heading${Math.min(heading[1].length, 3)}"/></w:pPr>${inline(heading[2])}</w:p>`;
  }

  const li = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
  if (li) {
    return `<w:p><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:r><w:t xml:space="preserve">${/^\s*\d/.test(line) ? `${/^\s*(\d+)/.exec(line)![1]}.` : '•'}\t</w:t></w:r>${inline(li[1])}</w:p>`;
  }

  return `<w:p>${inline(line.trim())}</w:p>`;
}

function bodyOf(markdown: string): string {
  const body: string[] = [];
  const lines = markdown.replace(/\r/g, '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) {
      continue;
    }

    if (isTableStart(lines, i)) {
      const { xml, end } = table(lines, i);
      body.push(xml);
      i = end;
    } else {
      body.push(paragraph(lines[i]));
    }
  }

  return body.join('');
}

/** The parts every Word file needs around its body. */
function wordPackage(body: string): JSZip {
  const WORD_NAMESPACE = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const head = (level: number, sz: number) =>
    `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="280" w:after="100"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${sz}"/></w:rPr></w:style>`;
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
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${WORD_NAMESPACE}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${head(1, 36)}${head(2, 30)}${head(3, 26)}</w:styles>`
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${WORD_NAMESPACE}><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`
  );

  return zip;
}

/** A Word file from Markdown: headings, paragraphs, bullet and numbered lines, tables, bold, italic and code. */
export async function writeDocx(markdown: string, outputType: 'nodebuffer' | 'uint8array' = 'nodebuffer'): Promise<Buffer> {
  return wordPackage(bodyOf(markdown)).generateAsync({ type: outputType as 'nodebuffer', compression: 'DEFLATE' });
}
