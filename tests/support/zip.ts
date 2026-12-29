// Zips as a container sends them, and as a hostile one might.
import yazl from 'yazl';

const DATE = new Date(0);
const LINK_MODE = 0o120777;

export async function zipOf(files: Record<string, string>, links: Record<string, string> = {}): Promise<Uint8Array> {
  const zip = new yazl.ZipFile();
  for (const [path, content] of Object.entries(files)) {
    zip.addBuffer(Buffer.from(content), path, { mtime: DATE, forceDosTimestamp: true });
  }

  for (const [path, target] of Object.entries(links)) {
    zip.addBuffer(Buffer.from(target), path, { mtime: DATE, mode: LINK_MODE, forceDosTimestamp: true });
  }

  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) {
    chunks.push(chunk as Buffer);
  }

  return new Uint8Array(Buffer.concat(chunks));
}

/** A name a zip writer would refuse to write: put in place of another of the same length. */
export function escaping(zip: Uint8Array, name: string, instead: string): Uint8Array {
  const text = Buffer.from(zip).toString('latin1').replaceAll(name, instead);

  return new Uint8Array(Buffer.from(text, 'latin1'));
}
