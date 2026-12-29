import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readText, writeAtomic } from '../json-file';
import type { TextFile, TextFileOptions, UserFiles } from './types';

/** A small file that is just that, for an app that is alone with its disk. */
export function diskFile(path: string, { isPrivate = false }: TextFileOptions = {}): TextFile {
  return {
    read: () => readText(path),
    write: (content) => {
      mkdirSync(dirname(path), { recursive: true });
      writeAtomic(path, content, isPrivate ? 0o600 : undefined);
    },
    remove: () => rmSync(path, { force: true })
  };
}

const nothingToDo = () => Promise.resolve();

/**
 * A user's files where the app has always kept them: small ones under `textsDir`, folders under `foldersDir` with the lists that are about
 * them. Each is kept once written.
 */
export function createDiskFiles({ textsDir, foldersDir }: { textsDir: string; foldersDir: string }): UserFiles {
  const isAboutFolders = (name: string) => name.startsWith('skills/') || name.startsWith('plugins/');

  return {
    isInDatabase: false,
    texts: { file: (name, options) => diskFile(join(isAboutFolders(name) ? foldersDir : textsDir, name), options) },
    folders: { root: foldersDir, saved: nothingToDo, removed: nothingToDo },
    keepDuring: (work) => work(),
    settled: nothingToDo,
    refresh: nothingToDo,
    onChanged: () => () => undefined
  };
}
