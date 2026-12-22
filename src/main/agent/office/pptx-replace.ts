import { posix } from 'node:path';
import { openDocument } from '@betteroffice/agents';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import JSZip from 'jszip';
import { buildDeck, COVER_LAYOUTS, type SlideSpec } from './pptx';
import { deckTheme, templateTheme, themeNamed, writeTheme, type Brand, type DeckTheme } from './pptx-theme';

/**
 * Re-renders one slide of an existing deck from a slide spec. The engine that edits decks cannot make charts or tables, so the slide is
 * built by our own generator as a one-slide deck and its parts are moved into the file. Everything else in the deck is left alone.
 */

const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';

interface Rel {
  id: string;
  type: string;
  target: string;
  external: boolean;
}

const attr = (tag: string, name: string): string => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
const relsPath = (part: string) => posix.join(posix.dirname(part), '_rels', `${posix.basename(part)}.rels`);
/** A relationship target as a path in the zip. */
const resolve = (part: string, target: string) => (target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(part), target));
const text = async (zip: JSZip, path: string): Promise<string> => (await zip.file(path)?.async('string')) ?? '';

async function relsOf(zip: JSZip, part: string): Promise<Rel[]> {
  const rels = await text(zip, relsPath(part));

  return [...rels.matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => ({
    id: attr(tag, 'Id'),
    type: attr(tag, 'Type').split('/').pop()!,
    target: attr(tag, 'Target'),
    external: attr(tag, 'TargetMode') === 'External'
  }));
}

const relXml = (rel: Rel & { fullType: string }) =>
  `<Relationship Id="${rel.id}" Type="${rel.fullType}" Target="${rel.target}"${rel.external ? ' TargetMode="External"' : ''}/>`;

/** The slide parts in the order the user sees them. */
async function slideParts(zip: JSZip): Promise<string[]> {
  const rels = await relsOf(zip, 'ppt/presentation.xml');
  const presentation = await text(zip, 'ppt/presentation.xml');
  const ids = [...presentation.matchAll(/<p:sldId\b[^>]*>/g)].map(([tag]) => attr(tag, 'r:id'));

  return ids.map((id) => resolve('ppt/presentation.xml', rels.find((rel) => rel.id === id)!.target));
}

/** A free part name like the given one: chart1.xml may become chart3.xml. */
function freeName(zip: JSZip, path: string): string {
  const ext = posix.extname(path);
  const stem = path.slice(0, -ext.length).replace(/[\d-]+$/, '');
  let next = 1;
  while (zip.file(`${stem}${next}${ext}`)) {
    next++;
  }

  return `${stem}${next}${ext}`;
}

/** Copies a part, and the parts it points to, under free names. Gives the new path. */
async function copyPart(from: JSZip, to: JSZip, path: string, types: string): Promise<{ path: string; types: string }> {
  const name = freeName(to, path);
  to.file(name, await from.file(path)!.async('uint8array'));
  const override = [...types.matchAll(/<Override\b[^>]*>/g)].map(([match]) => match).find((element) => attr(element, 'PartName') === `/${path}`);
  let added = override ? override.replace(`PartName="/${path}"`, `PartName="/${name}"`) : '';
  let rels = await text(from, relsPath(path));
  if (rels) {
    for (const rel of await relsOf(from, path)) {
      if (rel.external) {
        continue;
      }

      const child = await copyPart(from, to, resolve(path, rel.target), types);
      added += child.types;
      rels = rels.replace(`Target="${rel.target}"`, `Target="/${child.path}"`);
    }

    to.file(relsPath(name), rels);
  }

  return { path: name, types: added };
}

const SLIDE_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml';
const EMPTY_SLIDE = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld></p:sld>`;

/** The first slide layout whose XML matches. */
async function findLayout(zip: JSZip, match: RegExp): Promise<string | undefined> {
  for (const path of Object.keys(zip.files)
    .filter((path) => /^ppt\/slideLayouts\/[^/]+\.xml$/.test(path))
    .sort()) {
    if (match.test(await text(zip, path))) {
      return path;
    }
  }

  return undefined;
}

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

/** Moves slide `from` of the donor deck onto the slide part of the target. */
async function transplant(
  zip: JSZip,
  donor: JSZip,
  { from, part, spec, look }: { from: number; part: string; spec: SlideSpec; look: DeckTheme }
): Promise<void> {
  const source = `ppt/slides/slide${from}.xml`;
  const { theme: theme, template } = look;
  const cover = COVER_LAYOUTS.includes(spec.layout);

  // The background lives on our layouts, which this deck may not have, so the slide carries its own.
  const bg = cover && !theme.dark ? theme.panel : theme.bg;
  // A user's template keeps its own background, unless the slide is a full picture.
  let slide = await text(donor, source);
  if (!template) {
    slide = slide.replace(
      /(<p:cSld\b[^>]*>)(?:<p:bg>.*?<\/p:bg>)?/s,
      `$1<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bg}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`
    );
  }

  const fullTypes = async (archive: JSZip, partPath: string) => {
    const xml = await text(archive, relsPath(partPath));
    const full = new Map([...xml.matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => [attr(tag, 'Id'), attr(tag, 'Type')]));

    const rels = await relsOf(archive, partPath);

    return rels.map((rel) => ({ ...rel, fullType: full.get(rel.id)! }));
  };

  const old = await fullTypes(zip, part);
  // What belongs to the slide rather than to its content.
  const kept = old.filter((rel) => !['chart', 'image', 'hyperlink', 'oleObject', 'package', 'video', 'audio', 'media'].includes(rel.type));

  // Our own layout when the deck has it, for the slide number.
  const ours = await findLayout(zip, new RegExp(`<p:cSld name="${cover ? 'COVER' : 'CONTENT'}"`));
  const layout = kept.find((rel) => rel.type === 'slideLayout');
  if (!template && ours && layout) {
    layout.target = `/${ours}`;
  }

  const donorTypes = await text(donor, '[Content_Types].xml');
  let addedTypes = '';
  const free = (() => {
    let i = 1;
    const taken = new Set(kept.map((rel) => rel.id));

    return () => {
      while (taken.has(`rId${i}`)) {
        i++;
      }

      taken.add(`rId${i}`);

      return `rId${i}`;
    };
  })();
  const renamed = new Map<string, string>();
  for (const rel of await fullTypes(donor, source)) {
    if (rel.type === 'slideLayout' || rel.type === 'notesSlide') {
      continue;
    }

    const id = free();
    renamed.set(rel.id, id);
    if (rel.external) {
      kept.push({ ...rel, id });
    } else {
      const copy = await copyPart(donor, zip, resolve(source, rel.target), donorTypes);
      addedTypes += copy.types;
      kept.push({ ...rel, id, target: `/${copy.path}` });
    }
  }

  slide = slide.replace(/\b(r:(?:id|embed|link))="([^"]*)"/g, (match, name, id) => (renamed.has(id) ? `${name}="${renamed.get(id)}"` : match));

  // Drop the charts and pictures only the old slide used.
  const others = new Set<string>();
  for (const path of Object.keys(zip.files).filter((path) => path.endsWith('.xml') && path !== part)) {
    for (const rel of await relsOf(zip, path)) {
      if (!rel.external) {
        others.add(resolve(path, rel.target));
      }
    }
  }

  for (const rel of old) {
    if (kept.some((keptRel) => keptRel.id === rel.id && keptRel.type === rel.type) || rel.external || !['chart', 'image'].includes(rel.type)) {
      continue;
    }

    const gone = resolve(part, rel.target);
    if (others.has(gone)) {
      continue;
    }

    zip.remove(gone);
    zip.remove(relsPath(gone));
  }

  zip.file(part, slide);
  zip.file(
    relsPath(part),
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${REL_NS}">${kept.map(relXml).join('')}</Relationships>`
  );

  // Content types for what was added, without entries for what is gone.
  let types = await text(zip, '[Content_Types].xml');
  types = types.replace(/<Override\b[^>]*\/>/g, (tag) => (zip.file(attr(tag, 'PartName').slice(1)) ? tag : ''));
  const extensions = new Set([...types.matchAll(/<Default\b[^>]*>/g)].map(([tag]) => attr(tag, 'Extension').toLowerCase()));
  for (const [tag] of donorTypes.matchAll(/<Default\b[^>]*\/>/g)) {
    if (!extensions.has(attr(tag, 'Extension').toLowerCase())) {
      addedTypes += tag;
    }
  }

  zip.file('[Content_Types].xml', types.replace('</Types>', `${addedTypes}</Types>`));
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
