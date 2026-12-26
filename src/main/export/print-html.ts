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

async function printWithHeadlessChrome(html: string): Promise<Uint8Array> {
  const chrome = findHeadlessChrome();
  if (!chrome) {
    throw new Error('PDF export requires Chrome or Chromium on the server (set PENGY_CHROME_PATH).');
  }

  const dir = mkdtempSync(join(tmpdir(), 'pengy-pdf-'));
  const htmlPath = join(dir, 'doc.html');
  const pdfPath = join(dir, 'doc.pdf');
  try {
    writeFileSync(htmlPath, html, 'utf8');
    await execFileAsync(
      chrome,
      ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-pdf-header-footer', `--print-to-pdf=${pdfPath}`, `file://${htmlPath}`],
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
    return printWithHeadlessChrome(html);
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
