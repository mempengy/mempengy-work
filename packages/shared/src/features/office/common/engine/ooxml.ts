import JSZip from 'jszip';

/**
 * PptxGenJS lists slide masters in [Content_Types].xml that it never writes (one per extra slide). PowerPoint ignores
 * that, but other readers fail on it (the in-app viewer drew nothing). This drops manifest entries for parts that are
 * not in the file, and leaves everything else alone.
 */
export async function dropDanglingParts(bytes: Uint8Array | ArrayBuffer): Promise<{ zip: JSZip; changed: boolean }> {
  const zip = await JSZip.loadAsync(bytes);
  const contentTypes = zip.file('[Content_Types].xml');
  if (!contentTypes) {
    return { zip, changed: false };
  }

  const xml = await contentTypes.async('string');
  const fixed = xml.replace(/<Override\b[^>]*\/>/g, (tag) => {
    const part = /PartName="\/?([^"]+)"/.exec(tag)?.[1];

    return part && !zip.file(part) ? '' : tag;
  });
  if (fixed === xml) {
    return { zip, changed: false };
  }

  zip.file('[Content_Types].xml', fixed);

  return { zip, changed: true };
}
