/** A skill: a folder with a SKILL.md the agent reads when a task matches its description. */
type SkillCommon = { id: string; dir: string; name: string; description: string; enabled: boolean; error?: string };

export type SkillInfo = SkillCommon &
  (
    | { source: 'user' | 'project' | 'builtin' }
    | { source: 'plugin'; /** The plugin that brought it. */ plugin: string }
    | { source: 'github'; /** The repository and optional folder path it came from, when that is known. */ origin?: string }
  );

export interface GithubSkillPreview {
  key: string;
  repo: string;
  ref?: string;
  path?: string;
  name: string;
  description: string;
  files: number;
  fingerprint: string;
}

/** A catalog of plugins, kept on GitHub or at a web address. */
export interface MarketplaceInfo {
  name: string;
  source: string;
  description?: string;
  owner?: string;
  pluginCount: number;
  updatedAt: number;
}

export interface CatalogPlugin {
  key: string;
  name: string;
  displayName?: string;
  marketplace: string;
  description: string;
  category?: string;
  author?: string;
  version?: string;
  homepage?: string;
  tags?: string[];
  installed: boolean;
  updateAvailable: boolean;
  /** Why Mempengy cannot install it, if it cannot. */ unsupported?: string;
}

export interface InstalledPlugin {
  key: string;
  name: string;
  displayName?: string;
  marketplace: string;
  version?: string;
  enabled: boolean;
  description?: string;
  author?: string;
  installedAt: number;
  skills: number;
  connectors: number;
  /** The operator of the server gives it to everyone: it can be switched off, not removed. */
  isFromOperator?: true;
}

export interface PluginsState {
  marketplaces: MarketplaceInfo[];
  catalog: CatalogPlugin[];
  installed: InstalledPlugin[];
}

/** What a plugin contains, shown before anything is installed. `fingerprint` ties the install to exactly this. */
export interface PluginPreview {
  key: string;
  name: string;
  displayName?: string;
  description: string;
  version?: string;
  author?: string;
  homepage?: string;
  installedVersion?: string;
  skills: { name: string; description: string }[];
  connectors: { name: string; kind: 'command' | 'url'; target: string }[];
  unsupported: string[];
  warnings: string[];
  fingerprint: string;
}
