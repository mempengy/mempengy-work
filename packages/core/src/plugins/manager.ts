import { randomBytes } from 'node:crypto';
import { Changed } from '../changes';
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CatalogPlugin, InstalledPlugin, MarketplaceInfo, PluginPreview, PluginsState } from '@mempengy/shared/ipc';
import type { McpServerConfig } from '../agent/mcp';
import { parseJson } from '../json-file';
import type { TextFile } from '../user-files';
import { fingerprintOf } from '../user-files/folder-archive';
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
import { placeInFolder, type OperatorPlugins, type PluginPlace } from './place';
import type { InstalledRecord, MarketplaceRecord, PluginSkill, StateFile } from './records';
import { fetchTree, MAX_FILES, MAX_PLUGIN, previewOf, stagePlugin } from './stage';
import { StagedPlugins } from './staged';

/** Where the agent sees an installed plugin's skills. */
export const PLUGIN_SKILLS_ROUTE = '/skills/plugins/';

const MAX_MARKETPLACE = 120 * 1024 * 1024;
/** How long what one user just downloaded of a marketplace will do for another who adds it. */
const FRESH_CATALOG_MS = 60 * 60_000;

/** Built-in marketplaces every user starts with. */
export const BUILTIN_MARKETPLACES = ['mempengy/mempengy-official-plugins', 'mempengy/coding-skills'];

/**
 * Marketplaces (catalogs on GitHub or at a URL) and the plugins installed from them. A plugin can bring skills and
 * connectors; nothing from a plugin runs until the user has seen what it contains and installed it.
 */
export class PluginManager {
  /** Plugins were installed, turned on or off, or removed: their skills and connectors changed. */
  readonly changed = new Changed();
  private readonly place: PluginPlace;
  private readonly file: TextFile;
  private readonly installedDir: string;
  private state: StateFile;
  private readonly staged = new StagedPlugins();
  private catalogCache = new Map<string, { entries: CatalogEntry[]; readAt: number }>();
  /** The revision of each of the operator's plugins that was copied into `installedDir`, by folder. */
  private readonly operatorCopies = new Map<string, number>();

  /** `place` may be a folder that holds everything. */
  constructor(
    place: string | PluginPlace,
    private net: Net = realNet,
    private readonly operatorPlugins: () => OperatorPlugins | undefined = () => undefined
  ) {
    this.place = typeof place === 'string' ? placeInFolder(place) : place;
    this.file = this.place.state;
    this.installedDir = this.place.installedDir;
    mkdirSync(this.installedDir, { recursive: true });
    this.state = this.readState();
    this.copyOperatorPlugins();
  }

  private readState(): StateFile {
    return { marketplaces: [], installed: [], ...parseJson<Partial<StateFile>>(this.file.read(), {}) };
  }

  /** Reads what is installed again: another server, or the operator, installed, removed or switched something. */
  reload(): void {
    this.state = this.readState();
    this.catalogCache.clear();
    this.copyOperatorPlugins();
    // Another server may have added a marketplace that this one has not downloaded.
    this.initialCatalog = undefined;
    this.changed.emit();
  }

  get installedRoot() {
    return this.installedDir;
  }

  /** The user's own plugins, then the operator's, which one of their own with the same name replaces. */
  private get records(): (InstalledRecord & { isFromOperator?: true })[] {
    const own = this.state.installed;
    const switchedOff = new Set(this.state.disabledOperatorPlugins ?? []);
    const given = (this.operatorPlugins()?.records ?? []).filter((record) => !own.some((mine) => mine.key === record.key));

    return [...own, ...given.map((record) => ({ ...record, enabled: record.enabled && !switchedOff.has(record.key), isFromOperator: true as const }))];
  }

  /** The operator's plugins beside the user's own, where the agent and the copy for the shell look for them. They are not saved as the user's. */
  private copyOperatorPlugins(): void {
    const source = this.operatorPlugins()?.installedDir;
    const given = this.records.filter((record) => record.isFromOperator);
    const own = new Set(this.state.installed.map((record) => record.folder));
    for (const folder of this.operatorCopies.keys()) {
      if (!given.some((record) => record.folder === folder)) {
        this.operatorCopies.delete(folder);
        if (!own.has(folder)) {
          rmSync(join(this.installedDir, folder), { recursive: true, force: true });
        }
      }
    }

    for (const { folder, revision = 0 } of given) {
      const from = join(source!, folder);
      if (this.operatorCopies.get(folder) !== revision && existsSync(from)) {
        this.replaceFolder(folder, from);
        this.operatorCopies.set(folder, revision);
      }
    }
  }

  private replaceFolder(folder: string, from: string): void {
    const to = join(this.installedDir, folder);
    const next = `${to}.new`;
    rmSync(next, { recursive: true, force: true });
    cpSync(from, next, { recursive: true, dereference: false });
    rmSync(to, { recursive: true, force: true });
    renameSync(next, to);
  }

  private save() {
    this.file.write(JSON.stringify(this.state, null, 2));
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

  private store(marketplace: Pick<MarketplaceRecord, 'name' | 'source'>, cat: Catalog, tree?: { root: string; cleanup: () => void }) {
    const dest = this.place.catalogDir(marketplace);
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
    this.catalogCache.delete(marketplace.name);
  }

  private catalogFile(marketplace: Pick<MarketplaceRecord, 'name' | 'source'>): string {
    return join(this.place.catalogDir(marketplace), 'marketplace.json');
  }

  /** When this server downloaded what a marketplace lists, or 0 when it has not. */
  private downloadedAt(marketplace: Pick<MarketplaceRecord, 'name' | 'source'>): number {
    return statSync(this.catalogFile(marketplace), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  }

  async addMarketplace(input: string): Promise<PluginsState> {
    const source = parseSourceInput(input);
    const startedAt = Date.now();
    const name = this.recentName(source) ?? (await this.download(source));
    if (this.state.marketplaces.some((marketplace) => marketplace.name === name)) {
      throw new Error(copy.system.plugins.alreadyAdded(name));
    }

    this.state.marketplaces.push({ name, source, addedAt: Date.now(), updatedAt: Math.min(startedAt, this.downloadedAt({ name, source })) });
    this.save();

    return this.snapshot();
  }

  /** The name of a marketplace that another user's use of it brought to this server a moment ago. */
  private recentName(source: MarketplaceRecord['source']): string | undefined {
    const marketplace = { name: '', source };
    if (!this.place.isCatalogShared || Date.now() - this.downloadedAt(marketplace) > FRESH_CATALOG_MS) {
      return undefined;
    }

    const listed = readOptionalJson(this.catalogFile(marketplace));

    return typeof listed?.name === 'string' ? listed.name : undefined;
  }

  /** Downloads what a marketplace lists and gives its name. One the user already has is left as it is. */
  private async download(source: MarketplaceRecord['source']): Promise<string> {
    const { cat, tree } = await this.load(source);
    if (this.state.marketplaces.some((marketplace) => marketplace.name === cat.name)) {
      tree?.cleanup();
      throw new Error(copy.system.plugins.alreadyAdded(cat.name));
    }

    this.store({ name: cat.name, source }, { ...cat }, tree);

    return cat.name;
  }

  /** Downloads the marketplaces this server has not got, or has from before another server refreshed them. */
  private async fetchMissingCatalogs(): Promise<void> {
    const missing = this.state.marketplaces.filter((marketplace) => this.downloadedAt(marketplace) < Math.floor(marketplace.updatedAt));
    const isWanted = this.place.isCatalogShared ? () => true : (marketplace: MarketplaceRecord) => this.downloadedAt(marketplace) === 0;
    let hasFetched = false;
    for (const marketplace of missing.filter(isWanted)) {
      try {
        const { cat, tree } = await this.load(marketplace.source);
        this.store(marketplace, cat, tree);
        hasFetched = true;
      } catch (error) {
        console.warn(`[plugins] Could not download the marketplace ${marketplace.name}:`, error);
      }
    }

    if (hasFetched) {
      this.marketplacesAdded.emit();
    }
  }

  readonly marketplacesAdded = new Changed();
  private initialCatalog?: Promise<void>;

  /** The idle task and Plugins share one attempt per launch. */
  prepareMarketplaces() {
    return (this.initialCatalog ??= this.fetchMissingCatalogs()
      .then(() => this.addBuiltinMarketplaces())
      .catch((error) => console.warn('[plugins] Could not add the built-in marketplaces:', error)));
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

    const startedAt = Date.now();
    const { cat, tree } = await this.load(marketplace.source);
    if (cat.name !== name) {
      tree?.cleanup();
      throw new Error(copy.system.plugins.renamed);
    }

    this.store(marketplace, cat, tree);
    marketplace.updatedAt = startedAt;
    this.save();

    return this.snapshot();
  }

  removeMarketplace(name: string): PluginsState {
    const removed = this.state.marketplaces.find((marketplace) => marketplace.name === name);
    this.state.marketplaces = this.state.marketplaces.filter((marketplace) => marketplace.name !== name);
    if (removed && !this.place.isCatalogShared) {
      rmSync(this.place.catalogDir(removed), { recursive: true, force: true });
    }

    this.catalogCache.delete(name);
    this.save();

    return this.snapshot();
  }

  private entries(name: string): CatalogEntry[] {
    const marketplace = this.state.marketplaces.find((candidate) => candidate.name === name);
    if (!marketplace) {
      return [];
    }

    const downloadedAt = this.downloadedAt(marketplace);
    const cached = this.catalogCache.get(name);
    if (cached?.readAt === downloadedAt) {
      return cached.entries;
    }

    const listed = readOptionalJson(this.catalogFile(marketplace));
    const entries = Array.isArray(listed?.plugins) ? listed.plugins.filter(isCatalogEntry) : [];
    this.catalogCache.set(name, { entries, readAt: downloadedAt });

    return entries;
  }

  snapshot(): PluginsState {
    const marketplaces: MarketplaceInfo[] = this.state.marketplaces.map((marketplace) => {
      const listed = readOptionalJson(this.catalogFile(marketplace));

      return marketplaceInfo(marketplace, listed, this.entries(marketplace.name).length);
    });
    const installed = new Map(this.records.map((record) => [record.key, record]));
    const catalog: CatalogPlugin[] = this.state.marketplaces.flatMap((marketplace) =>
      this.entries(marketplace.name).map((e) => catalogPlugin(marketplace, e, installed.get(`${e.name}@${marketplace.name}`)))
    );
    const list: InstalledPlugin[] = this.records.map((record) => ({
      ...installedPlugin(record, Object.keys(this.connectorsOf(record)).length),
      ...(record.isFromOperator ? { isFromOperator: true as const } : {})
    }));

    return { marketplaces, catalog, installed: list };
  }

  async inspect(key: string): Promise<PluginPreview> {
    this.staged.sweep();
    this.staged.discard(key);

    const stagedFiles = await this.stage(key);
    try {
      const record = this.state.installed.find((i) => i.key === key);
      const contents = pluginContents(stagedFiles.dir, stagedFiles.entry, join(this.installedDir, this.folderOf(key)));
      const preview = previewOf(key, {
        entry: stagedFiles.entry,
        contents,
        files: await fingerprintOf(stagedFiles.dir),
        installedVersion: record?.version
      });
      this.staged.set(key, { dir: stagedFiles.dir, preview, at: Date.now(), sha: stagedFiles.sha });

      return preview;
    } catch (e) {
      stagedFiles.cleanup();
      throw e;
    }
  }

  private async stage(key: string) {
    await this.fetchMissingCatalogs();
    const [pluginName, marketplaceName] = key.split('@');
    const marketplace = this.state.marketplaces.find((candidate) => candidate.name === marketplaceName);
    const entry = marketplace && this.entries(marketplaceName).find((e) => e.name === pluginName);

    return stagePlugin(this.net, marketplace, entry, marketplace ? join(this.place.catalogDir(marketplace), 'repo') : '');
  }

  /** What `inspect` showed, while it can still be installed. */
  stagedPreview(key: string): PluginPreview | null {
    this.staged.sweep();

    return this.staged.get(key)?.preview ?? null;
  }

  /** What the user looked at. On another server than the one that showed it, it is fetched again: the fingerprint says whether it is the same. */
  private async stagedAs(key: string, fingerprint: string) {
    if (!this.staged.get(key) && this.place.isCatalogShared) {
      await this.inspect(key);
    }

    const staged = this.staged.get(key);
    if (!staged) {
      throw new Error(copy.system.plugins.reviewAgain);
    }

    if (staged.preview.fingerprint !== fingerprint) {
      throw new Error(copy.system.plugins.changed);
    }

    return staged;
  }

  /** Install exactly what `inspect` showed: if the files changed in between, the user must look again. */
  async install(key: string, fingerprint: string): Promise<PluginsState> {
    const staged = await this.stagedAs(key, fingerprint);
    const size = measure(staged.dir);
    if (size.bytes > MAX_PLUGIN || size.files > MAX_FILES) {
      throw new Error(copy.system.plugins.tooLarge);
    }

    const folder = this.folderOf(key);
    const [name, marketplace] = key.split('@');
    const entry = this.entries(marketplace).find((candidate) => candidate.name === name);
    this.replaceFolder(folder, staged.dir);
    this.operatorCopies.delete(folder);
    // First its files: a plugin that is listed is there for whichever server reads the list.
    await this.place.saved(folder);
    const to = join(this.installedDir, folder);
    const previous = this.state.installed.find((record) => record.key === key);
    const record: InstalledRecord = {
      key,
      name,
      marketplace,
      folder,
      version: staged.preview.version,
      sha: staged.sha,
      enabled: previous?.enabled ?? true,
      installedAt: previous?.installedAt ?? Date.now(),
      revision: Date.now(),
      description: staged.preview.description,
      author: staged.preview.author,
      displayName: staged.preview.displayName,
      skills: pluginContents(to, entry, to).skills.map((skill) => skill.rel),
      entry
    };
    this.state.installed = [...this.state.installed.filter((installed) => installed.key !== key), record];
    this.save();
    this.discard(key);
    this.changed.emit();

    return this.snapshot();
  }

  /** Puts in a plugin as another user has it, for the operator's command that hands one over. */
  async adopt(record: InstalledRecord, from: string): Promise<void> {
    this.replaceFolder(record.folder, from);
    await this.place.saved(record.folder);
    this.state.installed = [...this.state.installed.filter((installed) => installed.key !== record.key), { ...record, installedAt: Date.now() }];
    this.save();
    this.changed.emit();
  }

  /** The user's own installs with these keys, or all. */
  installed(keys?: readonly string[]): InstalledRecord[] {
    return this.state.installed.filter((record) => !keys || keys.includes(record.key));
  }

  discard(key: string) {
    this.staged.discard(key);
  }

  dispose() {
    this.staged.clear();
  }

  toggle(key: string, enabled: boolean): PluginsState {
    const record = this.records.find((candidate) => candidate.key === key);
    if (!record) {
      throw new Error(copy.system.plugins.notInstalled);
    }

    if (record.isFromOperator) {
      const others = (this.state.disabledOperatorPlugins ?? []).filter((disabled) => disabled !== key);
      this.state.disabledOperatorPlugins = enabled ? others : [...others, key];
    } else {
      record.enabled = enabled;
    }

    this.save();
    this.changed.emit();

    return this.snapshot();
  }

  uninstall(key: string): PluginsState {
    const record = this.records.find((candidate) => candidate.key === key);
    if (record?.isFromOperator) {
      throw new Error(copy.system.plugins.fromOperator);
    }

    this.state.installed = this.state.installed.filter((candidate) => candidate.key !== key);
    this.save();
    if (record) {
      rmSync(join(this.installedDir, record.folder), { recursive: true, force: true });
      void this.place.removed(record.folder).catch(() => undefined); // the call it is part of hears of a failure
      this.copyOperatorPlugins();
    }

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

    const entry = record.entry ?? this.entries(record.marketplace).find((candidate) => candidate.name === record.name);

    return pluginContents(dir, entry, dir).connectors;
  }

  /** Connectors of enabled plugins, named `<plugin>` or `<plugin>-<server>`, with the plugin that owns each. */
  connectors(): Record<string, McpServerConfig & { plugin: string }> {
    return namedConnectors(
      this.records.filter((record) => record.enabled),
      (record) => this.connectorsOf(record)
    );
  }

  skillItems(): PluginSkill[] {
    return this.records.flatMap((record) => installedSkills(this.installedDir, record));
  }

  isEnabled(folder: string) {
    return !!this.records.find((record) => record.folder === folder)?.enabled;
  }
}

export const newId = () => randomBytes(4).toString('hex');
