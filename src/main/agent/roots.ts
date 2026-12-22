import { isAbsolute, relative, resolve, sep } from 'node:path';

/**
 * A chat works in one main folder (`workspace`) and may have added folders. Relative and virtual paths (`src/a.ts`, `/src/a.ts`)
 * belong to the main folder; an added folder is reached by its real absolute path, the same one a shell command uses.
 */
export interface FolderConfig {
  configurable?: { workspace?: string; folders?: string[]; readOnlyFolders?: boolean };
}

export const foldersOf = (cfg: unknown): string[] => (cfg as FolderConfig | undefined)?.configurable?.folders ?? [];

/** The added folders a command of this call may write to. */
export const writableFoldersOf = (cfg: unknown): string[] => ((cfg as FolderConfig | undefined)?.configurable?.readOnlyFolders ? [] : foldersOf(cfg));

/** The folder a path belongs to, and the path to resolve inside it. It does not check containment: `inWorkspace` does that. */
export function rootFor(workspace: string, folders: string[], given = ''): { root: string; path: string; added: boolean } {
  if (folders.length && isAbsolute(given)) {
    const abs = resolve(given);
    const root = folders.find((folder) => abs === folder || abs.startsWith(folder + sep));
    if (root) {
      return { root, path: relative(root, abs) || '.', added: true };
    }
  }

  return { root: workspace, path: given, added: false };
}

/** Refuses a change in an added folder for a chat that may only read them. */
export function assertWritable(cfg: unknown, added: boolean) {
  if (added && (cfg as FolderConfig | undefined)?.configurable?.readOnlyFolders) {
    throw new Error('This folder is read-only for a background worker. Change files in the main folder only.');
  }
}
