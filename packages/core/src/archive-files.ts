// Folders packed as zips, for what is kept of skills, plugins and marketplaces: one place that reads, checks and writes them.
import { posix } from 'node:path';
import yauzl from 'yauzl';
import yazl from 'yazl';

export interface ArchiveLimits {
  unpackedBytes: number;
  files: number;
}

export interface ArchivedFile {
  content: Buffer;
  isExecutable: boolean;
}

export interface Unpacked {
  /** By path inside the folder. Only the files asked for. */
  files: Map<string, ArchivedFile>;
  /** Folders with entries of their own, which may be empty. */
  folders: string[];
  /** The path of every file, asked for or not. */
  names: Set<string>;
}

const LINK = 0o120000;
const KIND_OF_FILE = 0o170000;

/** Where in the folder an entry goes, or nothing for one that would leave it. */
export function placeInFolder(name: string): string | undefined {
  const path = posix.normalize(name);
  const isOutside = name.includes('\\') || name.includes('\0') || posix.isAbsolute(name) || name.split('/').includes('..') || path.startsWith('..');

  return isOutside ? undefined : path;
}

/** Reads a zip. A link, a path that leaves the folder or too much content refuses all of it. */
export async function readArchive(archive: Uint8Array, limits: ArchiveLimits, isWanted: (path: string) => boolean = () => true): Promise<Unpacked> {
  const zip = await yauzl.fromBufferPromise(Buffer.from(archive), { lazyEntries: true, strictFileNames: true });
  const unpacked: Unpacked = { files: new Map(), folders: [], names: new Set() };
  let bytes = 0;
  let entries = 0;
  for await (const entry of zip.eachEntry()) {
    const mode = entry.externalFileAttributes >>> 16;
    const path = placeInFolder(entry.fileName);
    if (path === undefined || (mode & KIND_OF_FILE) === LINK) {
      throw new Error(`The archive holds something that is not allowed: ${entry.fileName}`);
    }

    bytes += entry.uncompressedSize;
    entries++;
    if (bytes > limits.unpackedBytes || entries > limits.files) {
      throw new Error('The archive is too large.');
    }

    if (entry.fileName.endsWith('/')) {
      unpacked.folders.push(path);
      continue;
    }

    unpacked.names.add(path);
    if (!isWanted(path)) {
      continue;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of await zip.openReadStreamPromise(entry)) {
      chunks.push(chunk as Buffer);
    }

    unpacked.files.set(path, { content: Buffer.concat(chunks), isExecutable: !!(mode & 0o111) });
  }

  return unpacked;
}

/** The same content packs to the same bytes, so its hash says whether it changed. */
export async function writeArchive(files: Iterable<[string, ArchivedFile]>, limits: ArchiveLimits): Promise<Uint8Array> {
  const zip = new yazl.ZipFile();
  let bytes = 0;
  let count = 0;
  for (const [path, { content, isExecutable }] of files) {
    bytes += content.length;
    count++;
    if (count > limits.files) {
      throw new Error('The folder has too many files to keep.');
    }

    if (bytes > limits.unpackedBytes) {
      throw new Error('The folder is too large to keep.');
    }

    zip.addBuffer(content, path, { mtime: new Date(0), mode: isExecutable ? 0o100755 : 0o100644, forceDosTimestamp: true });
  }

  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) {
    chunks.push(chunk as Buffer);
  }

  return Buffer.concat(chunks);
}
