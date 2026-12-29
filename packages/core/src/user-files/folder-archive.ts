import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { isRecord } from '@mempengy/shared/guards';

const compress = promisify(gzip);
const expand = promisify(gunzip);

/** More than the largest plugin, so that an archive that is not one of ours cannot fill the memory. */
const MAX_UNPACKED = 256 * 1024 * 1024;

interface ArchivedFile {
  path: string;
  size: number;
  isExecutable: boolean;
}

export interface FolderArchive {
  bytes: Uint8Array;
  fingerprint: string;
}

async function listFiles(dir: string, prefix = ''): Promise<ArchivedFile[]> {
  const files: ArchivedFile[] = [];
  const entries = await readdir(join(dir, prefix), { withFileTypes: true });
  for (const entry of entries) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await listFiles(dir, path)));
    } else if (entry.isFile()) {
      const { size, mode } = await lstat(join(dir, path));
      files.push({ path, size, isExecutable: (mode & 0o100) !== 0 });
    }
  }

  return files;
}

/** The files of a folder before they are compressed: a line that lists them, then their bytes in that order. Links are left out. */
async function layOut(dir: string): Promise<Buffer> {
  const listed = await listFiles(dir);
  listed.sort((left, right) => (left.path < right.path ? -1 : 1));
  const contents: Buffer[] = [];
  const files: ArchivedFile[] = [];
  for (const file of listed) {
    const content = await readFile(join(dir, file.path));
    contents.push(content);
    files.push({ ...file, size: content.byteLength });
  }

  return Buffer.concat([Buffer.from(`${JSON.stringify(files)}\n`), ...contents]);
}

const digest = (laidOut: Uint8Array) => createHash('sha256').update(laidOut).digest('hex');

/** The same for the same files, whichever server packs them. */
export const fingerprintOf = async (dir: string): Promise<string> => digest(await layOut(dir));

export async function packFolder(dir: string): Promise<FolderArchive> {
  const laidOut = await layOut(dir);

  return { bytes: await compress(laidOut), fingerprint: digest(laidOut) };
}

function isArchivedFile(value: unknown): value is ArchivedFile {
  if (!isRecord(value) || typeof value.path !== 'string' || !Number.isSafeInteger(value.size) || (value.size as number) < 0) {
    return false;
  }

  const { path } = value;

  // A path decides where a file is written, so anything that could lead out of the folder is refused.
  return (
    path !== '' &&
    !isAbsolute(path) &&
    !path.includes('\\') &&
    !path.includes('\0') &&
    path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

/** Writes an archive's files into `dir`, which must be empty. Fails before it writes anything unless the archive is the one expected. */
export async function unpackFolder(bytes: Uint8Array, fingerprint: string, dir: string): Promise<void> {
  const laidOut = await expand(bytes, { maxOutputLength: MAX_UNPACKED });
  if (digest(laidOut) !== fingerprint) {
    throw new Error('A stored folder is not what was saved.');
  }

  const end = laidOut.indexOf('\n');
  const files: unknown = JSON.parse(laidOut.subarray(0, end).toString('utf8'));
  if (!Array.isArray(files) || !files.every(isArchivedFile)) {
    throw new Error('A stored folder has a file with a path that is not allowed.');
  }

  await mkdir(dir, { recursive: true });
  let at = end + 1;
  for (const { path, size, isExecutable } of files) {
    const target = join(dir, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, laidOut.subarray(at, at + size), { mode: isExecutable ? 0o755 : 0o644 });
    at += size;
  }
}
