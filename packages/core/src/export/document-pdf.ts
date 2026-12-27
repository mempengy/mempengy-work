import { renderDocumentHtml } from './document-html';
import { printHtmlToPdf } from './print-html';

/** A document's Markdown as a PDF. */
export async function writeDocumentPdf(markdown: string): Promise<Uint8Array> {
  return printHtmlToPdf(await renderDocumentHtml(markdown));
}
