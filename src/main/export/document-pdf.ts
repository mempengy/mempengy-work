import { renderDocumentHtml } from './document-html';

/** A document's Markdown as a PDF, printed by a window that is never shown and cannot run scripts or reach the network. */
export async function writeDocumentPdf(markdown: string): Promise<Uint8Array> {
  const { BrowserWindow } = await import('electron');
  const html = await renderDocumentHtml(markdown);
  const printer = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true } });
  try {
    await printer.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

    return await printer.webContents.printToPDF({ pageSize: 'A4', printBackground: true });
  } finally {
    printer.destroy();
  }
}
