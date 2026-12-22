import { posix } from 'node:path';
import type JSZip from 'jszip';

/** Reading and copying the parts inside a .pptx file. */

export const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';

export interface Rel {
  id: string;
  type: string;
  target: string;
  external: boolean;
}

export const attr = (tag: string, name: string): string => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
export const relsPath = (part: string) => posix.join(posix.dirname(part), '_rels', `${posix.basename(part)}.rels`);
/** A relationship target as a path in the zip. */
export const resolve = (part: string, target: string) => (target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(part), target));
export const text = async (zip: JSZip, path: string): Promise<string> => (await zip.file(path)?.async('string')) ?? '';

export async function relsOf(zip: JSZip, part: string): Promise<Rel[]> {
  const rels = await text(zip, relsPath(part));

  return [...rels.matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => ({
    id: attr(tag, 'Id'),
    type: attr(tag, 'Type').split('/').pop()!,
    target: attr(tag, 'Target'),
    external: attr(tag, 'TargetMode') === 'External'
  }));
}

export type FullRel = Rel & { fullType: string };

export const relXml = (rel: FullRel) =>
  `<Relationship Id="${rel.id}" Type="${rel.fullType}" Target="${rel.target}"${rel.external ? ' TargetMode="External"' : ''}/>`;

/** A free part name like the given one: chart1.xml may become chart3.xml. */
export function freeName(zip: JSZip, path: string): string {
  const ext = posix.extname(path);
  const stem = path.slice(0, -ext.length).replace(/[\d-]+$/, '');
  let next = 1;
  while (zip.file(`${stem}${next}${ext}`)) {
    next++;
  }

  return `${stem}${next}${ext}`;
}

/** Copies a part, and the parts it points to, under free names. Gives the new path. */
export async function copyPart(from: JSZip, to: JSZip, path: string, types: string): Promise<{ path: string; types: string }> {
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

/** The first slide layout whose XML matches. */
export async function findLayout(zip: JSZip, match: RegExp): Promise<string | undefined> {
  for (const path of Object.keys(zip.files)
    .filter((path) => /^ppt\/slideLayouts\/[^/]+\.xml$/.test(path))
    .sort()) {
    if (match.test(await text(zip, path))) {
      return path;
    }
  }

  return undefined;
}
