import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { tryElectron } from '../ipc/electron-ui';

const execFileAsync = promisify(execFile);

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable'
];

function findHeadlessChrome(): string | null {
  const configured = process.env['PENGY_CHROME_PATH'];
  if (configured && existsSync(configured)) {
    return configured;
  }

  for (const candidate of CHROME_CANDIDATES) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

const PDF_CSP_META =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\' data:; img-src data: blob:; font-src data:; script-src \'none\';" />';

function hardenHtmlForPdf(html: string, size?: { width: number; height: number }): string {
  const pageRule = size ? `<style>@page { size: ${size.width}in ${size.height}in; margin: 0; }</style>` : '';
  const injection = `${PDF_CSP_META}${pageRule}`;
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b([^>]*)>/i, `<head$1>${injection}`);
  }

  return `<!doctype html><html><head>${injection}</head><body>${html}</body></html>`;
}

async function printWithHeadlessChrome(html: string, size?: { width: number; height: number }): Promise<Uint8Array> {
  const chrome = findHeadlessChrome();
  if (!chrome) {
    throw new Error('PDF export requires Chrome or Chromium on the server (set PENGY_CHROME_PATH).');
  }

  const dir = mkdtempSync(join(tmpdir(), 'pengy-pdf-'));
  const htmlPath = join(dir, 'doc.html');
  const pdfPath = join(dir, 'doc.pdf');
  try {
    writeFileSync(htmlPath, hardenHtmlForPdf(html, size), 'utf8');
    await execFileAsync(
      chrome,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-javascript',
        '--disable-extensions',
        '--disable-background-networking',
        '--no-pdf-header-footer',
        `--print-to-pdf=${pdfPath}`,
        `file://${htmlPath}`
      ],
      { timeout: 30_000 }
    );

    return new Uint8Array(readFileSync(pdfPath));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A page of HTML printed to a PDF by Electron (Desktop) or headless Chrome/Chromium (Server). `size` is in inches; without it the page is A4. */
export async function printHtmlToPdf(html: string, size?: { width: number; height: number }): Promise<Uint8Array> {
  const electron = tryElectron();
  if (!electron) {
    return printWithHeadlessChrome(html, size);
  }

  const printer = new electron.BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true } });
  try {
    await printer.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

    return await printer.webContents.printToPDF({
      pageSize: size ?? 'A4',
      printBackground: true,
      margins: size ? { top: 0, bottom: 0, left: 0, right: 0 } : undefined
    });
  } finally {
    printer.destroy();
  }
}
