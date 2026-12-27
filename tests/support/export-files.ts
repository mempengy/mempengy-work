import { createWriteStream } from 'node:fs';
import { buffer } from 'node:stream/consumers';
import { finished } from 'node:stream/promises';
import yauzl from 'yauzl';
import yazl from 'yazl';

async function readParts(path: string): Promise<Map<string, Buffer>> {
  const parts = new Map<string, Buffer>();
  const zip = await yauzl.openPromise(path);
  for await (const entry of zip.eachEntry()) {
    parts.set(entry.fileName, await buffer(await zip.openReadStreamPromise(entry)));
  }

  return parts;
}

/** An export as a build made it that did not know one of the parts: neither the part nor its line in the manifest. */
export async function withoutPart(path: string, name: string): Promise<string> {
  const parts = await readParts(path);
  const manifest = JSON.parse(parts.get('manifest.json')!.toString()) as { files: Record<string, unknown> };
  parts.delete(name);
  delete manifest.files[name];
  parts.set('manifest.json', Buffer.from(JSON.stringify(manifest)));

  const zip = new yazl.ZipFile();
  for (const [partName, content] of parts) {
    zip.addBuffer(content, partName);
  }

  zip.end();
  const older = `${path}.older.zip`;
  await finished(zip.outputStream.pipe(createWriteStream(older)));

  return older;
}
