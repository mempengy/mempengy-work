import { openDocument } from '@betteroffice/agents';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import JSZip from 'jszip';
import { buildDeck, COVER_LAYOUTS, type SlideSpec } from './pptx';
import { deckTheme, templateTheme, themeNamed, writeTheme, type Brand, type DeckTheme } from './pptx-theme';
import { REL_NS, attr, relsPath, resolve, text, relsOf, freeName, findLayout } from './pptx-parts';
import { transplant } from './pptx-transplant';

/**
 * Re-renders one slide of an existing deck from a slide spec. The engine that edits decks cannot make charts or tables, so the slide is
 * built by our own generator as a one-slide deck and its parts are moved into the file. Everything else in the deck is left alone.
 */

/** The slide parts in the order the user sees them. */
async function slideParts(zip: JSZip): Promise<string[]> {
  const rels = await relsOf(zip, 'ppt/presentation.xml');
  const presentation = await text(zip, 'ppt/presentation.xml');
  const ids = [...presentation.matchAll(/<p:sldId\b[^>]*>/g)].map(([tag]) => attr(tag, 'r:id'));

  return ids.map((id) => resolve('ppt/presentation.xml', rels.find((rel) => rel.id === id)!.target));
}

const SLIDE_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml';
const EMPTY_SLIDE = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld></p:sld>`;

/** Adds an empty slide so it becomes number `n`, on the given layout. */
async function addSlide(zip: JSZip, slideNumber: number, layout: string): Promise<string> {
  const part = freeName(zip, 'ppt/slides/slide1.xml');
  zip.file(part, EMPTY_SLIDE);
  zip.file(
    relsPath(part),
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="/${layout}"/></Relationships>`
  );
  const presRels = await text(zip, 'ppt/_rels/presentation.xml.rels');
  let relNumber = 1;
  while (presRels.includes(`Id="rId${relNumber}"`)) {
    relNumber++;
  }

  zip.file(
    'ppt/_rels/presentation.xml.rels',
    presRels.replace(
      '</Relationships>',
      `<Relationship Id="rId${relNumber}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="/${part}"/></Relationships>`
    )
  );
  let pres = await text(zip, 'ppt/presentation.xml');
  const ids = [...pres.matchAll(/<p:sldId\b[^>]*>/g)].map(([tag]) => tag);
  const id = Math.max(255, ...ids.map((tag) => Number(attr(tag, 'id')))) + 1;
  const entry = `<p:sldId id="${id}" r:id="rId${relNumber}"/>`;
  if (!ids.length) {
    pres = pres.replace(/<p:sldIdLst\s*\/>|<p:sldIdLst>\s*<\/p:sldIdLst>/, '').replace('<p:sldSz', `<p:sldIdLst>${entry}</p:sldIdLst><p:sldSz`);
  } else {
    pres =
      slideNumber > ids.length ? pres.replace('</p:sldIdLst>', `${entry}</p:sldIdLst>`) : pres.replace(ids[slideNumber - 1], `${entry}${ids[slideNumber - 1]}`);
  }

  zip.file('ppt/presentation.xml', pres);
  const types = await text(zip, '[Content_Types].xml');
  zip.file('[Content_Types].xml', types.replace('</Types>', `<Override PartName="/${part}" ContentType="${SLIDE_TYPE}"/></Types>`));

  return part;
}

const save = (zip: JSZip) => zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });

export interface Redo {
  theme?: string;
  brand?: Brand;
  insert?: boolean;
}

/**
 * The deck with slide `n` (from 1) rendered again from `spec`, or with a new slide put there (`insert`). A replaced slide keeps its
 * place, id and comments, and its speaker notes. The theme defaults to the one the deck already uses.
 */
export async function replaceSlide(bytes: Uint8Array, slideNumber: number, spec: SlideSpec, redo: Redo = {}): Promise<{ bytes: Uint8Array; theme: string }> {
  const zip = await JSZip.loadAsync(bytes);
  let parts = await slideParts(zip);
  if (slideNumber > parts.length + (redo.insert ? 1 : 0)) {
    throw new Error(`There is no slide ${slideNumber}; the deck has ${parts.length}.`);
  }

  const partXml = await Promise.all(parts.map((path) => text(zip, path)));
  const xml = partXml.join('');
  const own = await deckTheme(zip, xml);
  const look: DeckTheme = redo.theme ? { theme: themeNamed(redo.theme, redo.brand), name: redo.theme, template: own.template } : own;
  if (redo.insert) {
    const layout = (await findLayout(zip, /type="blank"/)) ?? (await findLayout(zip, /<p:cSld name="Blank"/)) ?? (await findLayout(zip, /./));
    await addSlide(zip, slideNumber, layout!);
    parts = await slideParts(zip);
  }

  const donor = await JSZip.loadAsync(await buildDeck({ theme: look.theme, slides: [spec] }));
  await transplant(zip, donor, { from: 1, part: parts[slideNumber - 1], spec, look });

  return { bytes: await save(zip), theme: look.name };
}

/** The colour an empty slide on this layout shows. Backgrounds come from layouts, masters, pictures or gradients, so it is rendered. */
async function backgroundOf(bytes: Uint8Array, layout: string): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  await addSlide(zip, 1, layout);
  const doc = await openDocument(await save(zip), { format: 'pptx', name: 'template.pptx' });
  try {
    if (doc.format !== 'pptx') {
      throw new Error('The template is not a PowerPoint file.');
    }

    const { png } = await doc.preview(doc.outline({ limit: 1, shapeLimit: 1 }).slides[0].id, { scale: 0.25 });
    const img = await loadImage(Buffer.from(png));
    const context = createCanvas(img.width, img.height).getContext('2d');
    context.drawImage(img, 0, 0);
    // Where our titles and text go.
    const points = [
      [0.1, 0.12],
      [0.5, 0.12],
      [0.1, 0.5],
      [0.5, 0.5],
      [0.3, 0.8]
    ].map(([xRatio, yRatio]) => context.getImageData(Math.floor(xRatio * img.width), Math.floor(yRatio * img.height), 1, 1).data);

    return [0, 1, 2]
      .map((channel) =>
        points
          .map((pixel) => pixel[channel])
          .sort((first, second) => first - second)[2]
          .toString(16)
          .padStart(2, '0')
      )
      .join('')
      .toUpperCase();
  } finally {
    doc.close();
  }
}

/** 16:9 at the size the builder draws at. */
const SLIDE_SIZE = /<p:sldSz\b[^>]*cx="12192000"[^>]*cy="6858000"/;

/** A new deck on the user's own file: its masters, layouts, backgrounds, colours and fonts, with its sample slides taken out. */
export async function deckFromTemplate(template: Uint8Array, specs: SlideSpec[]): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(template);
  let pres = await text(zip, 'ppt/presentation.xml');
  if (!pres) {
    throw new Error('The template is not a PowerPoint file.');
  }

  if (!SLIDE_SIZE.test(pres)) {
    throw new Error('The template must use the 16:9 slide size of 13.33 x 7.5 inches (Design > Slide Size > Widescreen).');
  }

  // Take out the sample slides, their notes and comments.
  const samples = await slideParts(zip);
  let presRels = await text(zip, 'ppt/_rels/presentation.xml.rels');
  for (const part of samples) {
    for (const rel of await relsOf(zip, part)) {
      if (rel.external || !['notesSlide', 'comments'].includes(rel.type)) {
        continue;
      }

      const child = resolve(part, rel.target);
      zip.remove(child);
      zip.remove(relsPath(child));
    }

    zip.remove(part);
    zip.remove(relsPath(part));
    presRels = presRels.replace(/<Relationship\b[^>]*>/g, (tag) => (resolve('ppt/presentation.xml', attr(tag, 'Target')) === part ? '' : tag));
  }

  zip.file('ppt/_rels/presentation.xml.rels', presRels);
  pres = pres
    .replace(/<p:sldIdLst>.*?<\/p:sldIdLst>/s, '')
    .replace(/<p:custShowLst>.*?<\/p:custShowLst>/s, '')
    .replace(/<p:ext\b[^>]*>\s*<p14:sectionLst\b.*?<\/p:ext>/s, '');
  zip.file('ppt/presentation.xml', pres);
  // A .potx says it is a template; what we make is a presentation.
  const contentTypes = await text(zip, '[Content_Types].xml');
  const types = contentTypes.replace('presentationml.template.main+xml', 'presentationml.presentation.main+xml');
  zip.file(
    '[Content_Types].xml',
    types.replace(/<Override\b[^>]*\/>/g, (tag) => (zip.file(attr(tag, 'PartName').slice(1)) ? tag : ''))
  );

  const first = await findLayout(zip, /./);
  if (!first) {
    throw new Error('The template has no slide layouts.');
  }

  const blank = (await findLayout(zip, /type="blank"/)) ?? (await findLayout(zip, /type="titleOnly"/)) ?? first;
  const cover = (await findLayout(zip, /type="title"/)) ?? blank;
  const seen = await backgroundOf(await save(zip), blank);
  const theme = await templateTheme(zip, seen);
  const look: DeckTheme = { theme, name: 'template', template: true };
  const donor = await JSZip.loadAsync(await buildDeck({ theme, slides: specs }));
  for (const [i, spec] of specs.entries()) {
    const part = await addSlide(zip, i + 1, COVER_LAYOUTS.includes(spec.layout) ? cover : blank);
    await transplant(zip, donor, { from: i + 1, part, spec, look });
  }

  await writeTheme(zip, theme, `template-${theme.bg}`);

  return save(zip);
}
