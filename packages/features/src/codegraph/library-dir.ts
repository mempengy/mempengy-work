/**
 * Which folder CodeGraph keeps a project's index in, when each user can name their own.
 *
 * The library takes the name from `process.env.CODEGRAPH_DIR`, which every user of this process shares, and it reads it again and again
 * after it has waited for something: `CodeGraph.init` and `open` await their grammars before they find the folder, `indexAll` and `sync`
 * look at every folder they walk, and the watcher does at each change (`lib/dist/directory.js`, `index.js`, `extraction/index.js` and
 * `sync/watcher.js` of the version pinned in package.json). So setting the variable before a call is not enough, and a build takes too
 * long to run one user's at a time.
 *
 * Instead, the one file of the library that reads the variable (`directory.js`) is loaded with its own `process`, whose
 * `CODEGRAPH_DIR` is that of the work asking. Timers, watchers and promises started by that work keep it.
 *
 * One thing does not get the name: the library's own worker thread that counts changes not yet indexed, for a note on an answer. With
 * a folder of the user's own it finds nothing and the note is left out.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { dirname } from 'node:path';

/** The name for the work under way; empty for CodeGraph's usual folder. It is the work's, not the process's. */
const folderNames = new AsyncLocalStorage<string>();

/** Runs work of the library with `name` as the index folder's name, or its usual one when `name` is empty. */
export function runWithFolderName<Result>(name: string, work: () => Result): Result {
  return folderNames.run(name, work);
}

/** `Module` as Node has it: compiling a file's text into it is not in the published types. */
type CompilableModule = Module & { _compile(code: string, filename: string): void; libraryProcess: unknown };

const nodeModules = Module as unknown as { _nodeModulePaths(folder: string): string[] };

/** Puts the library's `directory.js`, reading the name above, where the rest of the library will find it. Call before loading the library. */
export function loadFolderNaming(directoryFile: string): void {
  const require = createRequire(import.meta.url);
  if (require.cache[directoryFile]) {
    return;
  }

  const directory = new Module(directoryFile) as CompilableModule;
  directory.filename = directoryFile;
  directory.paths = nodeModules._nodeModulePaths(dirname(directoryFile));
  const env = new Proxy(process.env, {
    get: (real, key) => (key === 'CODEGRAPH_DIR' ? folderNames.getStore() || undefined : real[key as string])
  });
  directory.libraryProcess = Object.create(process, { env: { value: env } });
  require.cache[directoryFile] = directory;
  try {
    // On the first line, so that the file's line numbers stay as they are.
    directory._compile(`"use strict"; const process = module.libraryProcess; ${readFileSync(directoryFile, 'utf8')}`, directoryFile);
    directory.loaded = true;
  } catch (error) {
    delete require.cache[directoryFile];
    throw error;
  }
}
