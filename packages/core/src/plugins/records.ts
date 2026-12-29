import type { CatalogEntry } from './catalog';

/** What is kept about marketplaces and installed plugins in `state.json`, and a skill found in a plugin. */
export interface MarketplaceRecord {
  name: string;
  source: { type: 'github'; repo: string } | { type: 'url'; url: string };
  addedAt: number;
  updatedAt: number;
}
export interface InstalledRecord {
  key: string;
  name: string;
  marketplace: string;
  folder: string;
  version?: string;
  sha?: string;
  enabled: boolean;
  installedAt: number;
  /** When these files were put here: an update changes it, so what runs from them is started again. */
  revision?: number;
  description?: string;
  author?: string;
  displayName?: string;
  skills: string[]; // skill folders, relative to the plugin
  /** What the marketplace said of it when it was installed. Older installs have none, and the marketplace is asked. */
  entry?: CatalogEntry;
}
export interface StateFile {
  /** Plugins the operator gives everyone that this user switched off, by key. */
  disabledOperatorPlugins?: string[];
  marketplaces: MarketplaceRecord[];
  installed: InstalledRecord[];
  /** Built-in marketplaces that have been added once, so a user who removes one does not get it back. */
  addedBuiltins?: string[];
  /** Kept for older state files: means the original official marketplace was already added once. */
  hasAddedOfficial?: boolean;
}

export interface PluginSkill {
  folder: string; // the plugin's folder under installed/
  plugin: string;
  dir: string; // skill folder name
  rel: string; // path to the skill folder inside the plugin
  file: string; // absolute path to SKILL.md
  name: string;
  description: string;
}
