// The user's skills, plugins and marketplaces in the container: fetched by hash, unpacked with nothing leaving their folder, and what
// was made, installed or removed here packed and sent back.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, lstatSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { readArchive, writeArchive, type ArchivedFile } from '../../archive-files';
import { ARCHIVE_LIMITS, CONTAINER_PATHS, PLUGIN_RECORD_FILE, type ContainerArchive, type ContainerData } from '../protocol';
import { readOptionalJson } from '../../plugins/files';
import type { InstalledRecord, MarketplaceRecord, StateFile } from '../../plugins/records';
import type { ControlSession } from './session';

const isSafeName = (name: string) => /^[A-Za-z0-9@][A-Za-z0-9@._-]{0,150}$/.test(name);

/** Unpacks a zip into a folder that does not exist yet. A link, a path that leaves it or too much content refuses the whole archive. */
export async function unpackArchive(archive: Uint8Array, into: string, limits = ARCHIVE_LIMITS): Promise<void> {
  const { files, folders } = await readArchive(archive, limits);
  mkdirSync(into, { recursive: true });
  for (const folder of folders) {
    mkdirSync(join(into, folder), { recursive: true });
  }

  for (const [path, { content, isExecutable }] of files) {
    const target = join(into, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, { mode: isExecutable ? 0o755 : 0o644 });
  }
}

/** The files of a folder, in a set order. Links are left out: what they point at is not the folder's. */
function filesOf(dir: string, prefix = ''): string[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const path = posix.join(prefix, entry.name);
      if (entry.isDirectory()) {
        return filesOf(dir, path);
      }

      return entry.isFile() ? [path] : [];
    })
    .sort();
}

/** What a folder holds, to tell whether it changed. */
export function fingerprintOf(dir: string): string {
  const hash = createHash('sha256');
  for (const path of filesOf(dir)) {
    const file = join(dir, path);
    hash.update(`${path}\0${lstatSync(file).mode & 0o111 ? 'x' : '-'}\0${statSync(file).size}\0`).update(readFileSync(file));
  }

  return hash.digest('hex');
}

interface PackOptions {
  /** Files put in beside the folder's own, in place of any of the same name. */
  added?: Record<string, string>;
  /** A top-level folder that is left out. */
  without?: string;
}

export async function packFolder(dir: string, { added = {}, without }: PackOptions = {}): Promise<Uint8Array> {
  const paths = filesOf(dir).filter((path) => !(path in added) && !(without && path.startsWith(`${without}/`)));
  // Told before the files are read.
  if (paths.length + Object.keys(added).length > ARCHIVE_LIMITS.files) {
    throw new Error('The folder has too many files to keep.');
  }

  function* contents(): Generator<[string, ArchivedFile]> {
    for (const path of paths) {
      yield [path, { content: readFileSync(join(dir, path)), isExecutable: !!(lstatSync(join(dir, path)).mode & 0o111) }];
    }

    for (const [path, content] of Object.entries(added)) {
      yield [path, { content: Buffer.from(content), isExecutable: false }];
    }
  }

  return writeArchive(contents(), ARCHIVE_LIMITS);
}

type Kind = ContainerArchive['kind'];
type SkillOperations = { put: ContainerData['setup']['putSkill']; remove: ContainerData['setup']['removeSkill'] };

/** A record as text that changes only when what it records does: whether a plugin is on is the person's choice, kept elsewhere. */
function recordText(record: InstalledRecord | MarketplaceRecord): string {
  const entries = Object.entries(record).filter(([name, value]) => name !== 'enabled' && value !== undefined);

  return JSON.stringify(Object.fromEntries(entries.sort(([first], [second]) => first.localeCompare(second))));
}

export interface ArchiveFolders {
  /** `<skills>/<name>/SKILL.md` */
  skills: string;
  /** The plugin manager's root: `installed/<folder>`, `marketplaces/<name>` and `state.json`. */
  plugins: string;
}

/** A plugin or a marketplace as it is here now. */
interface Kept {
  kind: 'plugin' | 'marketplace';
  name: string;
  fingerprint: string;
  isEnabled: boolean;
  pack: () => Promise<Uint8Array>;
}

/**
 * Keeps the folders as the control plane lists them. It remembers what it unpacked, so that it can tell what was changed here since:
 * that is sent back, and never overwritten by the copy it replaces.
 */
export class ArchiveSync {
  private readonly unpacked = new Map<string, { hash: string; fingerprint: string; isEnabled?: boolean }>();
  private sentBuiltins = '[]';
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly session: ControlSession,
    private readonly controlData: ContainerData,
    private readonly folders: ArchiveFolders
  ) {}

  private inTurn<Result>(work: () => Promise<Result>): Promise<Result> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);

    return next;
  }

  private folderOf({ kind, name }: { kind: Kind; name: string }): string {
    const parents = {
      skill: this.folders.skills,
      githubSkill: join(this.folders.skills, 'github'),
      plugin: join(this.folders.plugins, 'installed'),
      marketplace: join(this.folders.plugins, 'marketplaces')
    };

    return join(parents[kind], name);
  }

  private get stateFile(): string {
    return join(this.folders.plugins, 'state.json');
  }

  private readState(): StateFile {
    return { marketplaces: [], installed: [], ...(readOptionalJson(this.stateFile) ?? {}) };
  }

  private readRecord<Record>(archive: ContainerArchive): Record {
    return JSON.parse(readFileSync(join(this.folderOf(archive), PLUGIN_RECORD_FILE), 'utf8')) as Record;
  }

  private async fetch(hash: string): Promise<Uint8Array> {
    const response = await this.session.request(`${CONTAINER_PATHS.archives}/${hash}`);
    const archive = new Uint8Array(await response.arrayBuffer());
    if (archive.length > ARCHIVE_LIMITS.bytes || createHash('sha256').update(archive).digest('hex') !== hash) {
      throw new Error('The archive is not the one that was listed.');
    }

    return archive;
  }

  /** Brings the folders and `state.json` up to date. One archive that cannot be taken is reported and the rest go on. */
  apply(listed: ContainerArchive[], addedBuiltins: string[] = []): Promise<void> {
    return this.inTurn(async () => {
      const installed: InstalledRecord[] = [];
      const marketplaces: MarketplaceRecord[] = [];
      for (const archive of listed) {
        if (!isSafeName(archive.name) || !/^[a-f0-9]{64}$/.test(archive.hash)) {
          console.warn(`[container] An archive with an unusable name is left out.`);
          continue;
        }

        try {
          await this.take(archive);
          this.unpacked.get(`${archive.kind}/${archive.name}`)!.isEnabled = archive.isEnabled;
          if (archive.kind === 'plugin') {
            installed.push({ ...this.readRecord<InstalledRecord>(archive), folder: archive.name, enabled: archive.isEnabled });
          } else if (archive.kind === 'marketplace') {
            marketplaces.push(this.readRecord<MarketplaceRecord>(archive));
          }
        } catch (error) {
          console.warn(`[container] Could not take ${archive.kind} ${archive.name}: ${(error as Error).message}`);
        }
      }

      this.removeUnlisted(listed);
      this.writeGithubSources(listed);
      this.writeState(listed, { installed, marketplaces, addedBuiltins });
    });
  }

  private removeUnlisted(listed: ContainerArchive[]): void {
    const keys = new Set(listed.map(({ kind, name }) => `${kind}/${name}`));
    for (const key of this.unpacked.keys()) {
      if (!keys.has(key)) {
        const [kind, name] = key.split('/') as [Kind, string];
        rmSync(this.folderOf({ kind, name }), { recursive: true, force: true });
        this.unpacked.delete(key);
      }
    }
  }

  private get githubSourcesFile(): string {
    return join(this.folders.skills, 'github-sources.json');
  }

  /** Where each GitHub skill came from, as `SkillStore` reads it. */
  private writeGithubSources(listed: ContainerArchive[]): void {
    const sources = (readOptionalJson(this.githubSourcesFile) ?? {}) as Record<string, unknown>;
    for (const archive of listed.filter(({ kind, name }) => kind === 'githubSkill' && isSafeName(name))) {
      const record = readOptionalJson(join(this.folderOf(archive), PLUGIN_RECORD_FILE));
      if (record) {
        sources[archive.name] = record;
      }
    }

    mkdirSync(this.folders.skills, { recursive: true });
    writeFileSync(this.githubSourcesFile, JSON.stringify(sources));
  }

  /** What was installed or added here and is not yet with the control plane stays in the state. */
  private writeState(listed: ContainerArchive[], from: Required<Pick<StateFile, 'installed' | 'marketplaces' | 'addedBuiltins'>>): void {
    const before = this.readState();
    const isOnlyHere = (kind: Kind, name: string) =>
      !listed.some((archive) => archive.kind === kind && archive.name === name) && existsSync(this.folderOf({ kind, name }));
    const addedBuiltins = [...new Set([...from.addedBuiltins, ...(before.addedBuiltins ?? [])])];
    this.sentBuiltins = JSON.stringify(from.addedBuiltins);
    mkdirSync(this.folders.plugins, { recursive: true });
    writeFileSync(
      this.stateFile,
      JSON.stringify({
        marketplaces: [...from.marketplaces, ...before.marketplaces.filter(({ name }) => isOnlyHere('marketplace', name))],
        installed: [...from.installed, ...before.installed.filter(({ folder }) => isOnlyHere('plugin', folder))],
        addedBuiltins
      })
    );
  }

  private async take(archive: ContainerArchive): Promise<void> {
    const key = `${archive.kind}/${archive.name}`;
    const folder = this.folderOf(archive);
    if (this.unpacked.get(key)?.hash === archive.hash && existsSync(folder)) {
      return;
    }

    const content = await this.fetch(archive.hash);
    const staging = `${folder}.unpacking`;
    rmSync(staging, { recursive: true, force: true });
    try {
      await unpackArchive(content, staging);
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }

    rmSync(folder, { recursive: true, force: true });
    renameSync(staging, folder);
    const fingerprint = archive.kind === 'skill' || archive.kind === 'githubSkill' ? fingerprintOf(folder) : recordText(this.readRecord(archive));
    this.unpacked.set(key, { hash: archive.hash, fingerprint });
  }

  /** Sends what was made, installed, refreshed or removed here. What cannot be sent is said after the rest has gone. */
  sendChanges(): Promise<void> {
    return this.inTurn(async () => {
      const failures: string[] = [];
      const attempt = async (what: string, send: () => Promise<void>) => {
        try {
          await send();
        } catch (error) {
          failures.push(`Could not keep ${what}: ${(error as Error).message}`);
        }
      };

      await this.sendSkills(attempt);
      await this.sendPlugins(attempt);
      if (failures.length) {
        throw new Error(failures.join(' '));
      }
    });
  }

  private async sendSkills(attempt: Attempt): Promise<void> {
    const { setup } = this.controlData;
    await this.sendSkillsOf('skill', { put: setup.putSkill, remove: setup.removeSkill }, attempt);
    await this.sendSkillsOf('githubSkill', { put: setup.putGithubSkill, remove: setup.removeGithubSkill }, attempt);
  }

  private async sendSkillsOf(kind: 'skill' | 'githubSkill', { put, remove }: SkillOperations, attempt: Attempt): Promise<void> {
    const parent = this.folderOf({ kind, name: '' });
    const present = existsSync(parent)
      ? readdirSync(parent, { withFileTypes: true }).filter(
          (entry) => entry.isDirectory() && isSafeName(entry.name) && existsSync(join(parent, entry.name, 'SKILL.md'))
        )
      : [];
    const sources = (readOptionalJson(this.githubSourcesFile) ?? {}) as Record<string, unknown>;
    for (const { name } of present) {
      const folder = join(parent, name);
      const fingerprint = fingerprintOf(folder);
      if (this.unpacked.get(`${kind}/${name}`)?.fingerprint !== fingerprint) {
        const added: Record<string, string> = kind === 'githubSkill' && sources[name] ? { [PLUGIN_RECORD_FILE]: JSON.stringify(sources[name]) } : {};
        await attempt(`the skill ${name}`, async () => {
          const { hash } = await put(name, await packFolder(folder, { added }));
          this.unpacked.set(`${kind}/${name}`, { hash, fingerprint });
        });
      }
    }

    await this.sendRemovals(kind, new Set(present.map(({ name }) => name)), remove, attempt);
  }

  private async sendRemovals(kind: Kind, present: Set<string>, remove: (name: string) => Promise<void>, attempt: Attempt): Promise<void> {
    for (const key of this.unpacked.keys()) {
      const [keptKind, name] = key.split('/');
      if (keptKind === kind && !present.has(name)) {
        await attempt(`the removal of ${name}`, async () => {
          await remove(name);
          this.unpacked.delete(key);
        });
      }
    }
  }

  private keptHere(state: StateFile): Kept[] {
    const marketplaces = state.marketplaces.map((record): Kept => {
      const folder = this.folderOf({ kind: 'marketplace', name: record.name });
      const added = { [PLUGIN_RECORD_FILE]: JSON.stringify(record) };

      return {
        kind: 'marketplace',
        name: record.name,
        fingerprint: recordText(record),
        isEnabled: true,
        // A repository too large to keep is fetched again from its source by whoever needs it.
        pack: async () => {
          const whole = await packFolder(folder, { added }).catch(() => undefined);

          return whole && whole.length <= ARCHIVE_LIMITS.bytes ? whole : packFolder(folder, { added, without: 'repo' });
        }
      };
    });
    const plugins = state.installed.map((record): Kept => ({
      kind: 'plugin',
      name: record.folder,
      fingerprint: recordText(record),
      isEnabled: record.enabled !== false,
      pack: () => packFolder(this.folderOf({ kind: 'plugin', name: record.folder }), { added: { [PLUGIN_RECORD_FILE]: JSON.stringify(record) } })
    }));

    return [...marketplaces, ...plugins];
  }

  private async sendPlugins(attempt: Attempt): Promise<void> {
    const state = this.readState();
    const { setup } = this.controlData;
    const kept = this.keptHere(state).filter((item) => existsSync(this.folderOf(item)));
    for (const item of kept) {
      const key = `${item.kind}/${item.name}`;
      if (this.unpacked.get(key)?.fingerprint !== item.fingerprint) {
        await attempt(`the ${item.kind} ${item.name}`, async () => {
          const put = item.kind === 'plugin' ? setup.putPlugin : setup.putMarketplace;
          const { hash } = await put(item.name, await item.pack());
          // Whether it is on counts when it is new; after that it is a change of its own.
          this.unpacked.set(key, { hash, fingerprint: item.fingerprint, isEnabled: item.isEnabled });
        });
      }

      const known = this.unpacked.get(key);
      if (item.kind === 'plugin' && known && known.isEnabled !== item.isEnabled) {
        await attempt(`the switch of ${item.name}`, async () => {
          await setup.setPluginEnabled(item.name, item.isEnabled);
          known.isEnabled = item.isEnabled;
        });
      }
    }

    const namesOf = (kind: Kept['kind']) => new Set(kept.filter((item) => item.kind === kind).map((item) => item.name));
    await this.sendRemovals('plugin', namesOf('plugin'), (name) => setup.removePlugin(name), attempt);
    await this.sendRemovals('marketplace', namesOf('marketplace'), (name) => setup.removeMarketplace(name), attempt);

    const builtins = JSON.stringify(state.addedBuiltins ?? []);
    if (builtins !== this.sentBuiltins) {
      await attempt('which built-in marketplaces were added', async () => {
        await setup.setBuiltinMarketplaces(state.addedBuiltins ?? []);
        this.sentBuiltins = builtins;
      });
    }
  }
}

type Attempt = (what: string, send: () => Promise<void>) => Promise<void>;
