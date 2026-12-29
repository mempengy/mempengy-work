import type { CatalogPlugin, InstalledPlugin, MarketplaceInfo } from '@mempengy/shared/ipc';
import { isRecord, str } from '@mempengy/shared/guards';
import { copy } from '@mempengy/themes/active';
import type { InstalledRecord, MarketplaceRecord } from './records';
import { githubRepo, REPO, resolveSource } from './sources';

/** Reading marketplace files: what they list, and how the window shows it. */

export const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A plugin as a marketplace file lists it. Only the name and the source are checked on reading. */
export interface CatalogEntry {
  name: string;
  source: unknown;
  [field: string]: unknown;
}

export interface Catalog {
  name: string;
  description?: string;
  owner?: string;
  plugins: CatalogEntry[];
}

export const isCatalogEntry = (plugin: unknown): plugin is CatalogEntry =>
  isRecord(plugin) && typeof plugin.name === 'string' && NAME.test(plugin.name) && plugin.source !== undefined;

export const authorOf = (author: unknown): string | undefined => {
  if (typeof author === 'string') {
    return author;
  }

  return isRecord(author) ? str(author.name) : undefined;
};

/** A string or a list of them, as a list. */
export function asList(value: unknown): unknown[] {
  if (Array.isArray(value)) {
    return value;
  }

  return typeof value === 'string' ? [value] : [];
}

/** The servers in a connector file, which may or may not wrap them in `mcpServers`. */
export function serversIn(source: unknown): Record<string, unknown> {
  if (!source || typeof source !== 'object') {
    return {};
  }

  const wrapped = (source as { mcpServers?: unknown }).mcpServers;

  return (wrapped && typeof wrapped === 'object' ? wrapped : source) as Record<string, unknown>;
}

export const homepageOf = (value: unknown): string | undefined => (typeof value === 'string' && /^https?:\/\//.test(value) ? value : undefined);

/** A marketplace as the person typed it: a GitHub repository or the URL of its JSON file. */
export function parseSourceInput(input: string): MarketplaceRecord['source'] {
  const trimmed = input.trim();
  if (REPO.test(trimmed)) {
    return { type: 'github', repo: trimmed };
  }

  const gh = githubRepo(trimmed.replace(/\/tree\/.*$/, ''));
  if (gh) {
    return { type: 'github', repo: gh };
  }

  if (/^https:\/\/\S+\.json$/i.test(trimmed)) {
    return { type: 'url', url: trimmed };
  }

  throw new Error(copy.system.plugins.enterSource);
}

export function validCatalog(j: unknown): Catalog {
  if (!isRecord(j) || !Array.isArray(j.plugins)) {
    throw new Error(copy.system.plugins.notMarketplace);
  }

  if (typeof j.name !== 'string' || !NAME.test(j.name)) {
    throw new Error(copy.system.plugins.noName);
  }

  return {
    name: j.name,
    description: str(j.description),
    owner: authorOf(j.owner),
    plugins: j.plugins.filter(isCatalogEntry)
  };
}

export function marketplaceInfo(marketplace: MarketplaceRecord, listed: Record<string, unknown> | undefined, pluginCount: number): MarketplaceInfo {
  return {
    name: marketplace.name,
    source: marketplace.source.type === 'github' ? marketplace.source.repo : marketplace.source.url,
    description: str(listed?.description),
    owner: authorOf(listed?.owner),
    pluginCount,
    updatedAt: marketplace.updatedAt
  };
}

/** Why a listed plugin cannot be installed from here, if it cannot. */
function unsupportedReason(src: ReturnType<typeof resolveSource>, marketplace: MarketplaceRecord): string | undefined {
  if (src.kind === 'unsupported') {
    return src.reason;
  }

  return src.kind === 'relative' && marketplace.source.type !== 'github' ? copy.system.plugins.needsGithub : undefined;
}

function hasUpdate(entry: CatalogEntry, sha: string | undefined, record: InstalledRecord): boolean {
  return (!!sha && !!record.sha && sha !== record.sha) || (!!entry.version && !!record.version && entry.version !== record.version);
}

export function catalogPlugin(marketplace: MarketplaceRecord, entry: CatalogEntry, record: InstalledRecord | undefined): CatalogPlugin {
  const src = resolveSource(entry.source);
  const sha = src.kind === 'github' ? src.sha : undefined;

  return {
    key: `${entry.name}@${marketplace.name}`,
    name: entry.name,
    displayName: str(entry.displayName),
    marketplace: marketplace.name,
    description: str(entry.description) ?? '',
    category: str(entry.category),
    author: authorOf(entry.author),
    version: str(entry.version),
    homepage: homepageOf(entry.homepage),
    tags: Array.isArray(entry.tags) ? entry.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 6) : undefined,
    installed: !!record,
    updateAvailable: !!record && hasUpdate(entry, sha, record),
    unsupported: unsupportedReason(src, marketplace)
  };
}

export function installedPlugin(record: InstalledRecord, connectorCount: number): InstalledPlugin {
  return {
    key: record.key,
    name: record.name,
    displayName: record.displayName,
    marketplace: record.marketplace,
    version: record.version,
    enabled: record.enabled,
    description: record.description,
    author: record.author,
    installedAt: record.installedAt,
    skills: record.skills.length,
    connectors: connectorCount
  };
}

/** The folder an installed plugin is kept in, and the name its archive has. */
export function pluginFolderOf(key: string): string {
  const [pluginName, marketplaceName] = key.split('@');
  if (!NAME.test(pluginName) || !NAME.test(marketplaceName)) {
    throw new Error(copy.system.plugins.badName);
  }

  return `${marketplaceName}__${pluginName}`;
}
