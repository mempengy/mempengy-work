import { printHtmlToPdf } from '../../../src/feature-api/main';

const INCH = 96;

/** A deck's slide pictures as a PDF with one slide to a page, each page the shape of the slide. */
export async function writeDeckPdf(slides: { png: Uint8Array; width: number; height: number }[]): Promise<Uint8Array> {
  if (!slides.length) {
    throw new Error('The deck has no slides.');
  }

  const height = 7.5;
  const width = (height * slides[0].width) / slides[0].height;
  const pages = slides
    .map((slide) => `<img src="data:image/png;base64,${Buffer.from(slide.png).toString('base64')}" style="width:${width * INCH}px;height:${height * INCH}px">`)
    .join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>@page{margin:0}html,body{margin:0}img{display:block;page-break-after:always}img:last-child{page-break-after:auto}</style></head><body>${pages}</body></html>`;

  return printHtmlToPdf(html, { width, height });
}
