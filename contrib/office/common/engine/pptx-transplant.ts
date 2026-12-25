import type JSZip from 'jszip';
import { COVER_LAYOUTS, type SlideSpec } from './pptx';
import type { DeckTheme } from './pptx-theme';
import { REL_NS, attr, relsPath, resolve, text, relsOf, relXml, copyPart, findLayout, type FullRel } from './pptx-parts';

const CONTENT_TYPES_OF_REL = ['chart', 'image', 'hyperlink', 'oleObject', 'package', 'video', 'audio', 'media'];

/** Moves slide `from` of the donor deck onto the slide part of the target. */
export async function transplant(
  zip: JSZip,
  donor: JSZip,
  { from, part, spec, look }: { from: number; part: string; spec: SlideSpec; look: DeckTheme }
): Promise<void> {
  const source = `ppt/slides/slide${from}.xml`;
  const isCover = COVER_LAYOUTS.includes(spec.layout);
  const xml = withBackground(await text(donor, source), look, isCover);
  const old = await fullRels(zip, part);
  // What belongs to the slide rather than to its content.
  const kept = old.filter((rel) => !CONTENT_TYPES_OF_REL.includes(rel.type));
  if (!look.template) {
    await adoptOurLayout(zip, kept, isCover);
  }

  const donorTypes = await text(donor, '[Content_Types].xml');
  const { renamed, addedTypes } = await adoptRels({ zip, donor, source, kept, donorTypes });
  const slide = xml.replace(/\b(r:(?:id|embed|link))="([^"]*)"/g, (match, name, id) => (renamed.has(id) ? `${name}="${renamed.get(id)}"` : match));
  await removeOrphans(zip, part, old, kept);
  zip.file(part, slide);
  zip.file(
    relsPath(part),
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${REL_NS}">${kept.map(relXml).join('')}</Relationships>`
  );
  await updateContentTypes(zip, donorTypes, addedTypes);
}

/** The background lives on our layouts, which this deck may not have, so the slide carries its own. */
function withBackground(slide: string, { theme, template }: DeckTheme, isCover: boolean): string {
  // A user's template keeps its own background, unless the slide is a full picture.
  if (template) {
    return slide;
  }

  const background = isCover && !theme.dark ? theme.panel : theme.bg;

  return slide.replace(
    /(<p:cSld\b[^>]*>)(?:<p:bg>.*?<\/p:bg>)?/s,
    `$1<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${background}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`
  );
}

async function fullRels(archive: JSZip, partPath: string): Promise<FullRel[]> {
  const xml = await text(archive, relsPath(partPath));
  const full = new Map([...xml.matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => [attr(tag, 'Id'), attr(tag, 'Type')]));
  const rels = await relsOf(archive, partPath);

  return rels.map((rel) => ({ ...rel, fullType: full.get(rel.id)! }));
}

/** Our own layout when the deck has it, for the slide number. */
async function adoptOurLayout(zip: JSZip, kept: FullRel[], isCover: boolean): Promise<void> {
  const ours = await findLayout(zip, new RegExp(`<p:cSld name="${isCover ? 'COVER' : 'CONTENT'}"`));
  const layout = kept.find((rel) => rel.type === 'slideLayout');
  if (ours && layout) {
    layout.target = `/${ours}`;
  }
}

/** Gives out relationship ids that are not taken yet. */
function idSource(used: FullRel[]): () => string {
  let i = 1;
  const taken = new Set(used.map((rel) => rel.id));

  return () => {
    while (taken.has(`rId${i}`)) {
      i++;
    }

    taken.add(`rId${i}`);

    return `rId${i}`;
  };
}

/** Copies what the donor slide points at into the target, adding to `kept`. */
async function adoptRels({ zip, donor, source, kept, donorTypes }: { zip: JSZip; donor: JSZip; source: string; kept: FullRel[]; donorTypes: string }) {
  let addedTypes = '';
  const nextId = idSource(kept);
  const renamed = new Map<string, string>();
  for (const rel of await fullRels(donor, source)) {
    if (rel.type === 'slideLayout' || rel.type === 'notesSlide') {
      continue;
    }

    const id = nextId();
    renamed.set(rel.id, id);
    if (rel.external) {
      kept.push({ ...rel, id });
    } else {
      const copy = await copyPart(donor, zip, resolve(source, rel.target), donorTypes);
      addedTypes += copy.types;
      kept.push({ ...rel, id, target: `/${copy.path}` });
    }
  }

  return { renamed, addedTypes };
}

/** Drops the charts and pictures only the old slide used. */
async function removeOrphans(zip: JSZip, part: string, old: FullRel[], kept: FullRel[]): Promise<void> {
  const others = new Set<string>();
  for (const path of Object.keys(zip.files).filter((path) => path.endsWith('.xml') && path !== part)) {
    for (const rel of await relsOf(zip, path)) {
      if (!rel.external) {
        others.add(resolve(path, rel.target));
      }
    }
  }

  for (const rel of old) {
    const isKept = kept.some((keptRel) => keptRel.id === rel.id && keptRel.type === rel.type);
    if (isKept || rel.external || !['chart', 'image'].includes(rel.type) || others.has(resolve(part, rel.target))) {
      continue;
    }

    zip.remove(resolve(part, rel.target));
    zip.remove(relsPath(resolve(part, rel.target)));
  }
}

/** Content types for what was added, without entries for what is gone. */
async function updateContentTypes(zip: JSZip, donorTypes: string, added: string): Promise<void> {
  const current = await text(zip, '[Content_Types].xml');
  const types = current.replace(/<Override\b[^>]*\/>/g, (tag) => (zip.file(attr(tag, 'PartName').slice(1)) ? tag : ''));
  const extensions = new Set([...types.matchAll(/<Default\b[^>]*>/g)].map(([tag]) => attr(tag, 'Extension').toLowerCase()));
  const defaults = [...donorTypes.matchAll(/<Default\b[^>]*\/>/g)].map(([tag]) => tag).filter((tag) => !extensions.has(attr(tag, 'Extension').toLowerCase()));
  zip.file('[Content_Types].xml', types.replace('</Types>', `${added}${defaults.join('')}</Types>`));
}
