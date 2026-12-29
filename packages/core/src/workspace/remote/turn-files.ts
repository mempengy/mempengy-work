import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ExtensionFile } from './turns';

export const fileDigest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export function restoreFiles(root: string, files: ExtensionFile[]) {
  for (const file of files) {
    if (file.path.split('/').some((part) => !part || part === '.' || part === '..') || file.path.includes('\\') || fileDigest(file.bytes) !== file.digest) {
      throw new Error('Invalid file in the compute snapshot.');
    }

    const target = join(root, file.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.bytes, { flag: 'wx', mode: file.mode & 0o700 });
  }
}

export function collectFiles(root: string, prefix = ''): ExtensionFile[] {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((entry) => {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      return collectFiles(root, path);
    }

    if (!entry.isFile()) {
      throw new Error('Only regular files can be saved.');
    }

    const bytes = readFileSync(join(root, path));

    return [{ path, bytes, digest: fileDigest(bytes), mode: 0o600 }];
  });
}
