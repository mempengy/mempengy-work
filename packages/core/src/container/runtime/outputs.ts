// What a chat makes that no repository holds. The files of its `outputs` folder are kept as the chat's files after each turn; the rest
// of a folder that is no git repository goes with the container, and the person is told so (docs/container-contract.md).
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { ArtifactStore } from '../../artifacts';
import { isWithin } from '../../folder-access';
import { MAX_OUTPUT_FILES, OUTPUTS_FOLDER, publishOutputs, type OutputFile, type OutputsPublisher } from '../../outputs-sync';
import type { ThreadStore } from '../../threads';

const SEARCH_DEPTH = 4;
/** Folders looked into before a plain folder is taken to hold nothing: enough for any made by hand. */
const SEARCHED_FOLDERS = 2000;

/** The files below `dir`, links and hidden ones left out. */
function filesIn(dir: string, depth: number): string[] {
  if (!depth || !existsSync(dir) || !lstatSync(dir).isDirectory()) {
    return [];
  }

  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) {
      return [];
    }

    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return filesIn(path, depth - 1);
    }

    return entry.isFile() ? [path] : [];
  });
}

function listOutputs(folders: string[]): OutputFile[] {
  return folders
    .flatMap((folder) => {
      const outputs = join(folder, OUTPUTS_FOLDER);

      return filesIn(outputs, SEARCH_DEPTH).map((path) => {
        const { size, mtimeMs } = lstatSync(path);

        return { path, relativePath: relative(outputs, path), size, modifiedAt: mtimeMs };
      });
    })
    .sort((first, second) => first.relativePath.localeCompare(second.relativePath))
    .slice(0, MAX_OUTPUT_FILES);
}

export function createOutputs({ artifacts, threads }: { artifacts: ArtifactStore; threads: ThreadStore }) {
  const seen = new Map<string, Map<string, string>>();

  return (chatId: string): OutputsPublisher => {
    const kept = seen.get(chatId) ?? new Map<string, string>();
    seen.set(chatId, kept);

    return {
      publish: (folders) =>
        publishOutputs(
          {
            seen: kept,
            list: async () => listOutputs(folders),
            read: async (path) => readFileSync(path),
            store: async ({ title, format, bytes, markdown }) => {
              await artifacts.createFile(threads.cachedResourceThreadId(chatId), title, { format, bytes, markdown });
            }
          },
          folders
        ),
      // What was made before is back: repositories are restored, and the rest of a plain folder was said to be lost.
      isFreshComputer: async () => false
    };
  };
}

const isInRepository = (folder: string, top: string): boolean =>
  existsSync(join(folder, '.git')) || (folder !== top && isWithin(folder, top) && isInRepository(dirname(folder), top));

/** Whether a chat's folder holds files that nothing keeps. A repository inside it keeps its own, and `outputs` is stored. */
export function hasUnkeptFiles(folder: string, workspaceRoot: string): boolean {
  if (!existsSync(folder) || isInRepository(folder, workspaceRoot)) {
    return false;
  }

  const pending = [folder];
  for (let searched = 0; pending.length && searched < SEARCHED_FOLDERS; searched++) {
    const dir = pending.shift()!;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.name.startsWith('.') || (dir === folder && entry.name === OUTPUTS_FOLDER)) {
        continue;
      }

      if (entry.isFile()) {
        return true;
      }

      if (entry.isDirectory() && !existsSync(join(path, '.git'))) {
        pending.push(path);
      }
    }
  }

  return false;
}
