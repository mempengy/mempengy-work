/** A page of HTML printed to a PDF by a window that is never shown and cannot run scripts. `size` is in inches; without it the page is A4. */
export async function printHtmlToPdf(html: string, size?: { width: number; height: number }): Promise<Uint8Array> {
  const { BrowserWindow } = await import('electron');
  const printer = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true } });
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
