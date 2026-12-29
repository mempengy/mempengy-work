import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { diskFile, type TextFile, type UserFiles } from '../user-files';
import { PLUGIN_FOLDERS } from '../user-files/names';
import type { InstalledRecord, MarketplaceRecord } from './records';

/** Where a user's plugins are. */
export interface PluginPlace {
  /** What is installed, and from which marketplaces. */
  state: TextFile;
  /** One folder per plugin, whose files the agent reads. */
  installedDir: string;
  /** A plugin's folder was put there or replaced. Fails, with the folder as it was, when it cannot be kept. */
  saved(folder: string): Promise<void>;
  removed(folder: string): Promise<void>;
  /** Where what a marketplace lists is kept. It can always be downloaded again. */
  catalogDir(marketplace: Pick<MarketplaceRecord, 'name' | 'source'>): string;
  /** Whether other users' marketplaces are kept there too, so that a copy one of them just made will do. */
  isCatalogShared: boolean;
}

/** Plugins the operator gives everyone, in the operator's own installed folder. */
export interface OperatorPlugins {
  installedDir: string;
  records: InstalledRecord[];
}

export function placeInFolder(dir: string): PluginPlace {
  return {
    state: diskFile(join(dir, 'state.json')),
    installedDir: join(dir, 'installed'),
    saved: () => Promise.resolve(),
    removed: () => Promise.resolve(),
    catalogDir: ({ name }) => join(dir, 'marketplaces', name),
    isCatalogShared: false
  };
}

/** `catalogsDir` is one for the whole server: a marketplace is public, so what it lists is the same for everyone. */
export function placeInUserFiles({ texts, folders }: UserFiles, catalogsDir: string): PluginPlace {
  return {
    state: texts.file('plugins/state.json'),
    installedDir: join(folders.root, PLUGIN_FOLDERS),
    saved: (folder) => folders.saved(`${PLUGIN_FOLDERS}/${folder}`),
    removed: (folder) => folders.removed(`${PLUGIN_FOLDERS}/${folder}`),
    catalogDir: ({ source }) => join(catalogsDir, createHash('sha256').update(JSON.stringify(source)).digest('hex').slice(0, 32)),
    isCatalogShared: true
  };
}
