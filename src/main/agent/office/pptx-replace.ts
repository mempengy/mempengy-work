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
  return [...(await text(zip, relsPath(part))).matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => ({
    id: attr(tag, 'Id'),
    type: attr(tag, 'Type').split('/').pop()!,
    target: attr(tag, 'Target'),
    external: attr(tag, 'TargetMode') === 'External'
  }));
}

const relXml = (r: Rel & { fullType: string }) =>
  `<Relationship Id="${r.id}" Type="${r.fullType}" Target="${r.target}"${r.external ? ' TargetMode="External"' : ''}/>`;

/** The slide parts in the order the user sees them. */
async function slideParts(zip: JSZip): Promise<string[]> {
  const rels = await relsOf(zip, 'ppt/presentation.xml');
  const ids = [...(await text(zip, 'ppt/presentation.xml')).matchAll(/<p:sldId\b[^>]*>/g)].map(([tag]) => attr(tag, 'r:id'));

  return ids.map((id) => resolve('ppt/presentation.xml', rels.find((r) => r.id === id)!.target));
}

/** A free part name like the given one: chart1.xml may become chart3.xml. */
function freeName(zip: JSZip, path: string): string {
  const ext = posix.extname(path);
  const stem = path.slice(0, -ext.length).replace(/[\d-]+$/, '');
  let n = 1;
  while (zip.file(`${stem}${n}${ext}`)) {
    n++;
  }

  return `${stem}${n}${ext}`;
}

/** Copies a part, and the parts it points to, under free names. Gives the new path. */
async function copyPart(from: JSZip, to: JSZip, path: string, types: string): Promise<{ path: string; types: string }> {
  const name = freeName(to, path);
  to.file(name, await from.file(path)!.async('uint8array'));
  const override = [...types.matchAll(/<Override\b[^>]*>/g)].map(([t]) => t).find((t) => attr(t, 'PartName') === `/${path}`);
  let added = override ? override.replace(`PartName="/${path}"`, `PartName="/${name}"`) : '';
  let rels = await text(from, relsPath(path));
  if (rels) {
    for (const r of await relsOf(from, path)) {
      if (r.external) {
        continue;
      }

      const child = await copyPart(from, to, resolve(path, r.target), types);
      added += child.types;
      rels = rels.replace(`Target="${r.target}"`, `Target="/${child.path}"`);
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
    .filter((p) => /^ppt\/slideLayouts\/[^/]+\.xml$/.test(p))
    .sort()) {
    if (match.test(await text(zip, path))) {
      return path;
    }
  }

  return undefined;
}

/** Adds an empty slide so it becomes number `n`, on the given layout. */
async function addSlide(zip: JSZip, n: number, layout: string): Promise<string> {
  const part = freeName(zip, 'ppt/slides/slide1.xml');
  zip.file(part, EMPTY_SLIDE);
  zip.file(
    relsPath(part),
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="/${layout}"/></Relationships>`
  );
  const presRels = await text(zip, 'ppt/_rels/presentation.xml.rels');
  let r = 1;
  while (presRels.includes(`Id="rId${r}"`)) {
    r++;
  }

  zip.file(
    'ppt/_rels/presentation.xml.rels',
    presRels.replace(
      '</Relationships>',
      `<Relationship Id="rId${r}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="/${part}"/></Relationships>`
    )
  );
  let pres = await text(zip, 'ppt/presentation.xml');
  const ids = [...pres.matchAll(/<p:sldId\b[^>]*>/g)].map(([tag]) => tag);
  const id = Math.max(255, ...ids.map((tag) => Number(attr(tag, 'id')))) + 1;
  const entry = `<p:sldId id="${id}" r:id="rId${r}"/>`;
  if (!ids.length) {
    pres = pres.replace(/<p:sldIdLst\s*\/>|<p:sldIdLst>\s*<\/p:sldIdLst>/, '').replace('<p:sldSz', `<p:sldIdLst>${entry}</p:sldIdLst><p:sldSz`);
  } else {
    pres = n > ids.length ? pres.replace('</p:sldIdLst>', `${entry}</p:sldIdLst>`) : pres.replace(ids[n - 1], `${entry}${ids[n - 1]}`);
  }

  zip.file('ppt/presentation.xml', pres);
  const types = await text(zip, '[Content_Types].xml');
  zip.file('[Content_Types].xml', types.replace('</Types>', `<Override PartName="/${part}" ContentType="${SLIDE_TYPE}"/></Types>`));

  return part;
}

/** Moves slide `from` of the donor deck onto the slide part of the target. */
async function transplant(zip: JSZip, donor: JSZip, from: number, part: string, spec: SlideSpec, look: DeckTheme): Promise<void> {
  const source = `ppt/slides/slide${from}.xml`;
  const { theme: t, template } = look;
  const cover = COVER_LAYOUTS.includes(spec.layout);

  // The background lives on our layouts, which this deck may not have, so the slide carries its own.
  const bg = cover && !t.dark ? t.panel : t.bg;
  // A user's template keeps its own background, unless the slide is a full picture.
  let slide = await text(donor, source);
  if (!template) {
    slide = slide.replace(
      /(<p:cSld\b[^>]*>)(?:<p:bg>.*?<\/p:bg>)?/s,
      `$1<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bg}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`
    );
  }

  const fullTypes = async (z: JSZip, p: string) => {
    const xml = await text(z, relsPath(p));
    const full = new Map([...xml.matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => [attr(tag, 'Id'), attr(tag, 'Type')]));

    return (await relsOf(z, p)).map((r) => ({ ...r, fullType: full.get(r.id)! }));
  };

  const old = await fullTypes(zip, part);
  // What belongs to the slide rather than to its content.
  const kept = old.filter((r) => !['chart', 'image', 'hyperlink', 'oleObject', 'package', 'video', 'audio', 'media'].includes(r.type));

  // Our own layout when the deck has it, for the slide number.
  const ours = await findLayout(zip, new RegExp(`<p:cSld name="${cover ? 'COVER' : 'CONTENT'}"`));
  const layout = kept.find((r) => r.type === 'slideLayout');
  if (!template && ours && layout) {
    layout.target = `/${ours}`;
  }

  const donorTypes = await text(donor, '[Content_Types].xml');
  let addedTypes = '';
  const free = (() => {
    let i = 1;
    const taken = new Set(kept.map((r) => r.id));

    return () => {
      while (taken.has(`rId${i}`)) {
        i++;
      }

      taken.add(`rId${i}`);

      return `rId${i}`;
    };
  })();
  const renamed = new Map<string, string>();
  for (const r of await fullTypes(donor, source)) {
    if (r.type === 'slideLayout' || r.type === 'notesSlide') {
      continue;
    }

    const id = free();
    renamed.set(r.id, id);
    if (r.external) {
      kept.push({ ...r, id });
    } else {
      const copy = await copyPart(donor, zip, resolve(source, r.target), donorTypes);
      addedTypes += copy.types;
      kept.push({ ...r, id, target: `/${copy.path}` });
    }
  }

  slide = slide.replace(/\b(r:(?:id|embed|link))="([^"]*)"/g, (m, name, id) => (renamed.has(id) ? `${name}="${renamed.get(id)}"` : m));

  // Drop the charts and pictures only the old slide used.
  const others = new Set<string>();
  for (const p of Object.keys(zip.files).filter((f) => f.endsWith('.xml') && f !== part)) {
    for (const r of await relsOf(zip, p)) {
      if (!r.external) {
        others.add(resolve(p, r.target));
      }
    }
  }

  for (const r of old) {
    if (kept.some((k) => k.id === r.id && k.type === r.type) || r.external || !['chart', 'image'].includes(r.type)) {
      continue;
    }

    const gone = resolve(part, r.target);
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
export async function replaceSlide(bytes: Uint8Array, n: number, spec: SlideSpec, redo: Redo = {}): Promise<{ bytes: Uint8Array; theme: string }> {
  const zip = await JSZip.loadAsync(bytes);
  let parts = await slideParts(zip);
  if (n > parts.length + (redo.insert ? 1 : 0)) {
    throw new Error(`There is no slide ${n}; the deck has ${parts.length}.`);
  }

  const xml = (await Promise.all(parts.map((p) => text(zip, p)))).join('');
  const own = await deckTheme(zip, xml);
  const look: DeckTheme = redo.theme ? { theme: themeNamed(redo.theme, redo.brand), name: redo.theme, template: own.template } : own;
  if (redo.insert) {
    const layout = (await findLayout(zip, /type="blank"/)) ?? (await findLayout(zip, /<p:cSld name="Blank"/)) ?? (await findLayout(zip, /./));
    await addSlide(zip, n, layout!);
    parts = await slideParts(zip);
  }

  const donor = await JSZip.loadAsync(await buildDeck({ theme: look.theme, slides: [spec] }));
  await transplant(zip, donor, 1, parts[n - 1], spec, look);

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

    const png = (await doc.preview(doc.outline({ limit: 1, shapeLimit: 1 }).slides[0].id, { scale: 0.25 })).png;
    const img = await loadImage(Buffer.from(png));
    const g = createCanvas(img.width, img.height).getContext('2d');
    g.drawImage(img, 0, 0);
    // Where our titles and text go.
    const points = [
      [0.1, 0.12],
      [0.5, 0.12],
      [0.1, 0.5],
      [0.5, 0.5],
      [0.3, 0.8]
    ].map(([x, y]) => g.getImageData(Math.floor(x * img.width), Math.floor(y * img.height), 1, 1).data);

    return [0, 1, 2]
      .map((c) =>
        points
          .map((p) => p[c])
          .sort((a, b) => a - b)[2]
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
    for (const r of await relsOf(zip, part)) {
      if (r.external || !['notesSlide', 'comments'].includes(r.type)) {
        continue;
      }

      const child = resolve(part, r.target);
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
  const types = (await text(zip, '[Content_Types].xml')).replace('presentationml.template.main+xml', 'presentationml.presentation.main+xml');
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
    await transplant(zip, donor, i + 1, part, spec, look);
  }

  await writeTheme(zip, theme, `template-${theme.bg}`);

  return save(zip);
}
