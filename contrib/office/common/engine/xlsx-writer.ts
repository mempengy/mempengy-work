import JSZip from 'jszip';

/** Text made safe to put inside XML. */
const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export type Cell = string | number | boolean | null;
export interface Sheet {
  name: string;
  rows: Cell[][];
}

const colName = (i: number) => {
  let body = '';
  for (let rest = i + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    body = String.fromCharCode(65 + ((rest - 1) % 26)) + body;
  }

  return body;
};

function cellXml(value: Cell, ref: string, isHeader: boolean): string {
  if (value === null || value === undefined || value === '') {
    return '';
  }

  const st = isHeader ? ' s="1"' : '';
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `<c r="${ref}"${st}><v>${value}</v></c>`;
  }

  if (typeof value === 'boolean') {
    return `<c r="${ref}"${st} t="b"><v>${value ? 1 : 0}</v></c>`;
  }

  const text = String(value);
  if (text.startsWith('=') && text.length > 1) {
    return `<c r="${ref}"${st}><f>${esc(text.slice(1))}</f></c>`;
  }

  return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${esc(text)}</t></is></c>`;
}

function worksheet(sheet: Sheet): string {
  const rows = sheet.rows
    .map((row, ri) => `<row r="${ri + 1}">${row.map((value, ci) => cellXml(value, colName(ci) + (ri + 1), ri === 0)).join('')}</row>`)
    .join('');
  const width = Math.max(0, ...sheet.rows.map((row) => row.length));
  const cols = Array.from(
    { length: width },
    (_, column) =>
      `<col min="${column + 1}" max="${column + 1}" width="${Math.min(60, Math.max(10, ...sheet.rows.slice(0, 200).map((row) => String(row[column] ?? '').length + 2)))}" customWidth="1"/>`
  ).join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${rows}</sheetData></worksheet>`;
}

/** An Excel file from rows. A text cell starting with = is a formula. The first row is a bold header. */
export async function writeXlsx(sheets: Sheet[]): Promise<Buffer> {
  if (!sheets.length) {
    throw new Error('Give at least one sheet.');
  }

  const names = sheets.map((sheet, i) => (sheet.name || `Sheet${i + 1}`).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
  if (new Set(names.map((name) => name.toLowerCase())).size !== names.length) {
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
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((name, i) => `<sheet name="${esc(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
  );
  zip.file(
    'xl/styles.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>'
  );
  sheets.forEach((sheet, si) => zip.file(`xl/worksheets/sheet${si + 1}.xml`, worksheet(sheet)));

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
