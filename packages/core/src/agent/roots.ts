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

/** What the file backend is built for, from a tool call's config. */
export function filesScopeOf(config: unknown): { workspace: string; folders: string[]; isReadOnlyFolders: boolean } {
  const configurable = (config as FolderConfig | undefined)?.configurable;

  return { workspace: configurable?.workspace ?? '', folders: foldersOf(config), isReadOnlyFolders: !!configurable?.readOnlyFolders };
}

/** The path to give the file backend: the main folder's paths start at its root, and an added folder is reached by its absolute path. */
export function backendPathOf(placement: { path: string; added: boolean }, given: string): string {
  return placement.added ? resolve(given) : `/${placement.path.replace(/^\/+/, '')}`;
}

/** Refuses a change in an added folder for a chat that may only read them. */
export function assertWritable(cfg: unknown, added: boolean) {
  if (added && (cfg as FolderConfig | undefined)?.configurable?.readOnlyFolders) {
    throw new Error('This folder is read-only for this chat. Change files in the main folder only.');
  }
}
