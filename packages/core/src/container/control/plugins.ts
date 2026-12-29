// The user's plugins and marketplaces as a window sees and changes them, over the archives. What fetches and installs a plugin's own
// files runs in the user's container; here a catalog is fetched, and what is installed is switched or removed.
import { copy } from '@mempengy/themes/active';
import type { PluginPreview, PluginsState } from '@mempengy/shared/ipc';
import { isRecord } from '@mempengy/shared/guards';
import { parseMcpConfig, type McpServerConfig } from '../../agent/mcp';
import { writeArchive } from '../../archive-files';
import type { PluginsAtRest } from '../../ipc/extensions';
import type { TextFiles } from '../../json-file';
import { catalogPlugin, installedPlugin, marketplaceInfo, parseSourceInput, pluginFolderOf, validCatalog } from '../../plugins/catalog';
import { declaredConnectors } from '../../plugins/contents';
import { namedConnectors } from '../../plugins/installed';
import { BUILTIN_MARKETPLACES } from '../../plugins/manager';
import type { Net } from '../../plugins/net';
import type { InstalledRecord, MarketplaceRecord } from '../../plugins/records';
import { ARCHIVE_LIMITS, PLUGIN_RECORD_FILE } from '../protocol';
import type { UserArchives } from './archives';
import { DOCUMENTS_DIR } from './documents';
import { jsonOf, type ExtensionReader, type KeptPlugin } from './extension-index';

const MAX_CATALOG_BYTES = 5 * 1024 * 1024;
const BUILTINS_FILE = `${DOCUMENTS_DIR}/plugins.json`;

/** Where the catalog of a marketplace is read from: the one file of a repository that says what it offers. */
const catalogAddress = (source: MarketplaceRecord['source']) =>
  source.type === 'url' ? source.url : `https://raw.githubusercontent.com/${source.repo}/HEAD/.claude-plugin/marketplace.json`;

/** As declared. What a `${NAME}` stands for is read where the connector runs, never from this server's environment. */
function connectorsOf(plugin: KeptPlugin, reader: ExtensionReader): Record<string, McpServerConfig> {
  const { record, files } = plugin;
  const entry = reader.current.marketplaces.find((each) => each.record.name === record.marketplace)?.entries.find((each) => each.name === record.name);
  const manifest = jsonOf(files, '.claude-plugin/plugin.json') ?? {};
  const servers = declaredConnectors((path) => jsonOf(files, path), entry, manifest);

  return parseMcpConfig(JSON.stringify({ mcpServers: servers }));
}

export interface ControlPluginParts {
  ownerId: string;
  archives: UserArchives;
  reader: ExtensionReader;
  net: Net;
  /** The user's documents, where it is noted which built-in marketplaces were added. */
  files: TextFiles;
}

export class ControlPlugins implements PluginsAtRest {
  private prepared?: Promise<void>;

  constructor(private readonly parts: ControlPluginParts) {}

  snapshot(): PluginsState {
    const { marketplaces, plugins } = this.parts.reader.current;
    const installed = new Map(plugins.map(({ record }) => [record.key, record]));

    return {
      marketplaces: marketplaces.map(({ record, catalog, entries }) => marketplaceInfo(record, catalog, entries.length)),
      catalog: marketplaces.flatMap(({ record, entries }) =>
        entries.map((entry) => catalogPlugin(record, entry, installed.get(`${entry.name}@${record.name}`)))
      ),
      installed: plugins.map((plugin) => installedPlugin(plugin.record, Object.keys(connectorsOf(plugin, this.parts.reader)).length))
    };
  }

  /** The connectors of the plugins that are on, for the list a window shows of them. */
  connectors(): Record<string, McpServerConfig & { plugin: string }> {
    const enabled = this.parts.reader.current.plugins.filter(({ record }) => record.enabled);
    const byKey = new Map(enabled.map((plugin) => [plugin.record.key, plugin]));

    return namedConnectors(
      enabled.map((plugin) => plugin.record),
      (record: InstalledRecord) => connectorsOf(byKey.get(record.key)!, this.parts.reader)
    );
  }

  async toggle(key: string, isEnabled: boolean): Promise<PluginsState> {
    if (!this.installed(key)) {
      throw new Error(copy.system.plugins.notInstalled);
    }

    await this.parts.archives.setEnabled(this.parts.ownerId, 'plugin', pluginFolderOf(key), isEnabled);

    return this.reread();
  }

  async uninstall(key: string): Promise<PluginsState> {
    if (this.installed(key)) {
      await this.parts.archives.remove(this.parts.ownerId, 'plugin', pluginFolderOf(key));
    }

    return this.reread();
  }

  async addMarketplace(input: string): Promise<PluginsState> {
    const source = parseSourceInput(input);
    const catalog = await this.fetchCatalog(source);
    await this.parts.reader.load();
    if (this.marketplace(catalog.name)) {
      throw new Error(copy.system.plugins.alreadyAdded(catalog.name));
    }

    const now = Date.now();

    return this.keepMarketplace({ name: catalog.name, source, addedAt: now, updatedAt: now }, catalog);
  }

  async refreshMarketplace(name: string): Promise<PluginsState> {
    const record = this.marketplace(name)?.record;
    if (!record) {
      throw new Error(copy.system.plugins.unknownMarketplace);
    }

    const catalog = await this.fetchCatalog(record.source);
    if (catalog.name !== name) {
      throw new Error(copy.system.plugins.renamed);
    }

    return this.keepMarketplace({ ...record, updatedAt: Date.now() }, catalog);
  }

  async removeMarketplace(name: string): Promise<PluginsState> {
    if (this.marketplace(name)) {
      await this.parts.archives.remove(this.parts.ownerId, 'marketplace', name);
    }

    return this.reread();
  }

  /** The built-in marketplaces are added once for a user, wherever that happens first. */
  prepareMarketplaces(): Promise<void> {
    return (this.prepared ??= this.addBuiltins().catch((error: unknown) => console.warn('[plugins] Could not add the built-in marketplaces:', error)));
  }

  /** Nothing is fetched to be installed here, so nothing waits. */
  discard(): void {}

  stagedPreview(): PluginPreview | null {
    return null;
  }

  private async addBuiltins(): Promise<void> {
    const kept = JSON.parse(this.parts.files.read(BUILTINS_FILE) ?? '{}') as unknown;
    const added = new Set(isRecord(kept) && Array.isArray(kept.addedBuiltins) ? kept.addedBuiltins.filter((repo) => typeof repo === 'string') : []);
    const before = added.size;
    for (const repo of BUILTIN_MARKETPLACES) {
      if (added.has(repo)) {
        continue;
      }

      const isHere = this.parts.reader.current.marketplaces.some(({ record }) => record.source.type === 'github' && record.source.repo === repo);
      try {
        if (!isHere) {
          await this.addMarketplace(repo);
        }

        added.add(repo);
      } catch (error) {
        console.warn(`[plugins] Could not add ${repo}:`, error);
      }
    }

    if (added.size > before) {
      this.parts.files.write(BUILTINS_FILE, JSON.stringify({ addedBuiltins: [...added] }));
    }
  }

  private async fetchCatalog(source: MarketplaceRecord['source']) {
    return validCatalog(JSON.parse(await this.parts.net.text(catalogAddress(source), MAX_CATALOG_BYTES)));
  }

  private installed(key: string): KeptPlugin | undefined {
    return this.parts.reader.current.plugins.find(({ record }) => record.key === key);
  }

  private marketplace(name: string) {
    return this.parts.reader.current.marketplaces.find(({ record }) => record.name === name);
  }

  private async keepMarketplace(record: MarketplaceRecord, catalog: object): Promise<PluginsState> {
    const file = (content: unknown) => ({ content: Buffer.from(JSON.stringify(content)), isExecutable: false });
    const archive = await writeArchive(
      [
        ['marketplace.json', file(catalog)],
        [PLUGIN_RECORD_FILE, file(record)]
      ],
      ARCHIVE_LIMITS
    );
    await this.parts.archives.put(this.parts.ownerId, 'marketplace', record.name, archive);

    return this.reread();
  }

  private async reread(): Promise<PluginsState> {
    await this.parts.reader.load();

    return this.snapshot();
  }
}
