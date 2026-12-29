import { randomBytes } from 'node:crypto';
import { Changed } from '../changes';
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CatalogPlugin, InstalledPlugin, MarketplaceInfo, PluginPreview, PluginsState } from '@mempengy/shared/ipc';
import type { McpServerConfig } from '../agent/mcp';
import { writeJson } from '../json-file';
import { copy } from '@mempengy/themes/active';
import {
  catalogPlugin,
  installedPlugin,
  isCatalogEntry,
  marketplaceInfo,
  NAME,
  parseSourceInput,
  validCatalog,
  type Catalog,
  type CatalogEntry
} from './catalog';
import { pluginContents } from './contents';
import { measure, readOptionalJson } from './files';
import { installedSkills, namedConnectors } from './installed';
import { realNet, type Net } from './net';
import type { InstalledRecord, MarketplaceRecord, PluginSkill, StateFile } from './records';
import { fetchTree, MAX_FILES, MAX_PLUGIN, previewOf, stagePlugin } from './stage';
import { StagedPlugins } from './staged';

/** Where the agent sees an installed plugin's skills. */
export const PLUGIN_SKILLS_ROUTE = '/skills/plugins/';

const MAX_MARKETPLACE = 120 * 1024 * 1024;

/** Built-in marketplaces every user starts with. */
export const BUILTIN_MARKETPLACES = ['mempengy/mempengy-official-plugins', 'mempengy/coding-skills'];

/**
 * Marketplaces (catalogs on GitHub or at a URL) and the plugins installed from them. A plugin can bring skills and
 * connectors; nothing from a plugin runs until the user has seen what it contains and installed it.
 */
export class PluginManager {
  /** Plugins were installed, turned on or off, or removed: their skills and connectors changed. */
  readonly changed = new Changed();
  private file: string;
  private installedDir: string;
  private mpDir: string;
  private state: StateFile;
  private readonly staged = new StagedPlugins();
  private catalogCache = new Map<string, CatalogEntry[]>();

  constructor(
    private dir: string,
    private net: Net = realNet
  ) {
    mkdirSync(dir, { recursive: true });
    this.installedDir = join(dir, 'installed');
    this.mpDir = join(dir, 'marketplaces');
    mkdirSync(this.installedDir, { recursive: true });
    mkdirSync(this.mpDir, { recursive: true });
    this.file = join(dir, 'state.json');
    this.state = { marketplaces: [], installed: [], ...(readOptionalJson(this.file) ?? {}) };
  }

  /** Reads the state file again: another server on shared files installed, removed or switched something. */
  reload(): void {
    this.state = { marketplaces: [], installed: [], ...(readOptionalJson(this.file) ?? {}) };
    this.catalogCache.clear();
    this.changed.emit();
  }

  get installedRoot() {
    return this.installedDir;
  }

  private save() {
    writeJson(this.file, this.state, { pretty: true });
  }

  private async load(src: MarketplaceRecord['source']): Promise<{ cat: Catalog; tree?: { root: string; cleanup: () => void } }> {
    if (src.type === 'url') {
      return { cat: validCatalog(JSON.parse(await this.net.text(src.url, 5 * 1024 * 1024))) };
    }

    const tree = await fetchTree(this.net, src.repo, undefined, MAX_MARKETPLACE);
    try {
      const j = readOptionalJson(join(tree.root, '.claude-plugin', 'marketplace.json'));
      if (!j) {
        throw new Error(copy.system.plugins.noFile);
      }

      return { cat: validCatalog(j), tree };
    } catch (e) {
      tree.cleanup();
      throw e;
    }
  }

  private store(name: string, src: MarketplaceRecord['source'], cat: Catalog, tree?: { root: string; cleanup: () => void }) {
    const dest = join(this.mpDir, name);
    const next = `${dest}.new`;
    rmSync(next, { recursive: true, force: true });
    mkdirSync(next, { recursive: true });
    writeFileSync(join(next, 'marketplace.json'), JSON.stringify(cat));
    if (tree) {
      renameSync(tree.root, join(next, 'repo'));
    }

    rmSync(dest, { recursive: true, force: true });
    renameSync(next, dest);
    tree?.cleanup();
    this.catalogCache.delete(name);
  }

  async addMarketplace(input: string): Promise<PluginsState> {
    const src = parseSourceInput(input);
    const { cat, tree } = await this.load(src);
    if (this.state.marketplaces.some((marketplace) => marketplace.name === cat.name)) {
      tree?.cleanup();
      throw new Error(copy.system.plugins.alreadyAdded(cat.name));
    }

    this.store(cat.name, src, { ...cat }, tree);
    this.state.marketplaces.push({ name: cat.name, source: src, addedAt: Date.now(), updatedAt: Date.now() });
    this.save();

    return this.snapshot();
  }

  readonly marketplacesAdded = new Changed();
  private initialCatalog?: Promise<void>;

  /** The idle task and Plugins share one attempt per launch. */
  prepareMarketplaces() {
    return (this.initialCatalog ??= this.addBuiltinMarketplaces().catch((error) => console.warn('[plugins] Could not add the built-in marketplaces:', error)));
  }

  /** Add built-in marketplaces the first time the app can reach each one. A failure is left for the next launch. */
  async addBuiltinMarketplaces(): Promise<void> {
    const added = new Set(this.state.addedBuiltins ?? []);
    if (this.state.hasAddedOfficial) {
      added.add('mempengy/mempengy-official-plugins');
    }

    const alreadyAdded = added.size;
    const failures: unknown[] = [];

    for (const repo of BUILTIN_MARKETPLACES) {
      if (added.has(repo)) {
        continue;
      }

      if (!this.state.marketplaces.some((marketplace) => marketplace.source.type === 'github' && marketplace.source.repo === repo)) {
        try {
          await this.addMarketplace(repo);
        } catch (e) {
          failures.push(e);
          continue;
        }
      }

      added.add(repo);
    }

    if (added.size > alreadyAdded) {
      this.state.addedBuiltins = [...added];
      this.save();
      this.marketplacesAdded.emit();
    }

    if (failures.length > 0) {
      throw new AggregateError(failures, `Could not add ${failures.length} built-in marketplace(s).`);
    }
  }

  async refreshMarketplace(name: string): Promise<PluginsState> {
    const marketplace = this.state.marketplaces.find((candidate) => candidate.name === name);
    if (!marketplace) {
      throw new Error(copy.system.plugins.unknownMarketplace);
    }

    const { cat, tree } = await this.load(marketplace.source);
    if (cat.name !== name) {
      tree?.cleanup();
      throw new Error(copy.system.plugins.renamed);
    }

    this.store(name, marketplace.source, cat, tree);
    marketplace.updatedAt = Date.now();
    this.save();

    return this.snapshot();
  }

  removeMarketplace(name: string): PluginsState {
    this.state.marketplaces = this.state.marketplaces.filter((marketplace) => marketplace.name !== name);
    rmSync(join(this.mpDir, name), { recursive: true, force: true });
    this.catalogCache.delete(name);
    this.save();

    return this.snapshot();
  }

  private entries(name: string): CatalogEntry[] {
    const hit = this.catalogCache.get(name);
    if (hit) {
      return hit;
    }

    const j = readOptionalJson(join(this.mpDir, name, 'marketplace.json'));
    const entries = Array.isArray(j?.plugins) ? j.plugins.filter(isCatalogEntry) : [];
    this.catalogCache.set(name, entries);

    return entries;
  }

  snapshot(): PluginsState {
    const marketplaces: MarketplaceInfo[] = this.state.marketplaces.map((marketplace) => {
      const listed = readOptionalJson(join(this.mpDir, marketplace.name, 'marketplace.json'));

      return marketplaceInfo(marketplace, listed, this.entries(marketplace.name).length);
    });
    const installed = new Map(this.state.installed.map((i) => [i.key, i]));
    const catalog: CatalogPlugin[] = this.state.marketplaces.flatMap((marketplace) =>
      this.entries(marketplace.name).map((e) => catalogPlugin(marketplace, e, installed.get(`${e.name}@${marketplace.name}`)))
    );
    const list: InstalledPlugin[] = this.state.installed.map((record) => installedPlugin(record, Object.keys(this.connectorsOf(record)).length));

    return { marketplaces, catalog, installed: list };
  }

  async inspect(key: string): Promise<PluginPreview> {
    this.staged.sweep();
    this.staged.discard(key);

    await this.fetchRepository(key.split('@')[1]);
    const stagedFiles = await this.stage(key);
    try {
      const record = this.state.installed.find((i) => i.key === key);
      const contents = pluginContents(stagedFiles.dir, stagedFiles.entry, join(this.installedDir, this.folderOf(key)));
      const preview = previewOf(key, stagedFiles.entry, contents, record?.version);
      this.staged.set(key, { dir: stagedFiles.dir, preview, at: Date.now(), sha: stagedFiles.sha });

      return preview;
    } catch (e) {
      stagedFiles.cleanup();
      throw e;
    }
  }

  /** A marketplace that was kept without its repository, being too large, gets it from its source again. */
  private async fetchRepository(name: string | undefined) {
    const marketplace = this.state.marketplaces.find((candidate) => candidate.name === name);
    if (marketplace?.source.type === 'github' && !existsSync(join(this.mpDir, marketplace.name, 'repo'))) {
      await this.refreshMarketplace(marketplace.name);
    }
  }

  private stage(key: string) {
    const [pluginName, marketplaceName] = key.split('@');
    const marketplace = this.state.marketplaces.find((candidate) => candidate.name === marketplaceName);
    const entry = marketplace && this.entries(marketplaceName).find((e) => e.name === pluginName);

    return stagePlugin(this.net, marketplace, entry, join(this.mpDir, marketplaceName ?? '', 'repo'));
  }

  /** What `inspect` showed, while it can still be installed. */
  stagedPreview(key: string): PluginPreview | null {
    this.staged.sweep();

    return this.staged.get(key)?.preview ?? null;
  }

  /** Install exactly what `inspect` showed: if the files changed in between, the user must look again. */
  async install(key: string, fingerprint: string): Promise<PluginsState> {
    const staged = this.staged.get(key);
    if (!staged) {
      throw new Error(copy.system.plugins.reviewAgain);
    }

    if (staged.preview.fingerprint !== fingerprint) {
      throw new Error(copy.system.plugins.changed);
    }

    const folder = this.folderOf(key);
    const to = join(this.installedDir, folder);
    const next = `${to}.new`;
    rmSync(next, { recursive: true, force: true });
    cpSync(staged.dir, next, { recursive: true, dereference: false });
    const sz = measure(next);
    if (sz.bytes > MAX_PLUGIN || sz.files > MAX_FILES) {
      rmSync(next, { recursive: true, force: true });
      throw new Error(copy.system.plugins.tooLarge);
    }

    rmSync(to, { recursive: true, force: true });
    renameSync(next, to);
    const [name, marketplace] = key.split('@');
    const entry = this.entries(marketplace).find((e) => e.name === name);
    const prev = this.state.installed.find((i) => i.key === key);
    const rec: InstalledRecord = {
      key,
      name,
      marketplace,
      folder,
      version: staged.preview.version,
      sha: staged.sha,
      enabled: prev?.enabled ?? true,
      installedAt: prev?.installedAt ?? Date.now(),
      revision: Date.now(),
      description: staged.preview.description,
      author: staged.preview.author,
      displayName: staged.preview.displayName,
      skills: pluginContents(to, entry, to).skills.map((skill) => skill.rel)
    };
    this.state.installed = [...this.state.installed.filter((i) => i.key !== key), rec];
    this.save();
    this.discard(key);
    this.changed.emit();

    return this.snapshot();
  }

  discard(key: string) {
    this.staged.discard(key);
  }

  dispose() {
    this.staged.clear();
  }

  toggle(key: string, enabled: boolean): PluginsState {
    const record = this.state.installed.find((i) => i.key === key);
    if (!record) {
      throw new Error(copy.system.plugins.notInstalled);
    }

    record.enabled = enabled;
    this.save();
    this.changed.emit();

    return this.snapshot();
  }

  uninstall(key: string): PluginsState {
    const record = this.state.installed.find((i) => i.key === key);
    if (record) {
      rmSync(join(this.installedDir, record.folder), { recursive: true, force: true });
    }

    this.state.installed = this.state.installed.filter((i) => i.key !== key);
    this.save();
    this.changed.emit();

    return this.snapshot();
  }

  private folderOf(key: string) {
    const [pluginName, marketplaceName] = key.split('@');
    if (!NAME.test(pluginName) || !NAME.test(marketplaceName)) {
      throw new Error(copy.system.plugins.badName);
    }

    return `${marketplaceName}__${pluginName}`;
  }

  private connectorsOf(record: InstalledRecord): Record<string, McpServerConfig> {
    const dir = join(this.installedDir, record.folder);
    if (!existsSync(dir)) {
      return {};
    }

    const entry = this.entries(record.marketplace).find((e) => e.name === record.name);

    return pluginContents(dir, entry, dir).connectors;
  }

  /** Connectors of enabled plugins, named `<plugin>` or `<plugin>-<server>`, with the plugin that owns each. */
  connectors(): Record<string, McpServerConfig & { plugin: string }> {
    return namedConnectors(
      this.state.installed.filter((i) => i.enabled),
      (record) => this.connectorsOf(record)
    );
  }

  skillItems(): PluginSkill[] {
    return this.state.installed.flatMap((record) => installedSkills(this.installedDir, record));
  }

  isEnabled(folder: string) {
    return !!this.state.installed.find((i) => i.folder === folder)?.enabled;
  }
}

export const newId = () => randomBytes(4).toString('hex');
