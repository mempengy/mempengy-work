import { createHash } from 'node:crypto';
import { Changed } from './changes';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { parseSkillMetadata } from 'deepagents';
import type { GithubSkillPreview, SkillInfo } from '@mempengy/shared/ipc';
import { PLUGIN_SKILLS_ROUTE, realNet, type Net, type PluginSkill } from './plugins';
import { parseJson } from './json-file';
import { diskFile, type TextFile, type UserFiles, type UserFolders } from './user-files';
import { SKILL_FOLDERS } from './user-files/names';
import { copy } from '@mempengy/themes/active';
import { isRecord } from '@mempengy/shared/guards';

/** Where the agent sees skills: user ones through a route into app data, project ones inside the workspace. */
export const USER_SKILLS_ROUTE = '/skills/user/';
export const PROJECT_SKILLS_DIR = '.pengy/skills';
/** The skills that ship with the app. */
export const BUILTIN_SKILLS_ROUTE = '/skills/builtin/';

export const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const MAX_BYTES = 10 * 1024 * 1024;
export const MAX_FILES = 500;
export const MAX_REPOSITORY = 80 * 1024 * 1024;
export const run = promisify(execFile);
export const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;

export type GithubSource = { repo: string; ref?: string; path?: string; fingerprint: string; installedAt: number };
export type StagedGithubSkill = { dir: string; skillDir: string; source: Omit<GithubSource, 'installedAt'>; preview: GithubSkillPreview; at: number };

export const inside = (root: string, path: string) => {
  const fromRoot = relative(resolve(root), resolve(path));

  return fromRoot === '' || (!fromRoot.startsWith('..') && !fromRoot.startsWith(sep) && !/^[A-Za-z]:/.test(fromRoot));
};

export function removeLinks(dir: string) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isSymbolicLink()) {
      rmSync(path, { recursive: true, force: true });
    } else if (e.isDirectory()) {
      removeLinks(path);
    }
  }
}

export function fingerprint(dir: string): string {
  const hash = createHash('sha256');
  const walk = (root: string, prefix = '') => {
    for (const e of readdirSync(root, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const path = join(root, e.name);
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isSymbolicLink()) {
        throw new Error(copy.system.skills.hasLink);
      }

      hash.update(rel);
      if (e.isDirectory()) {
        walk(path, rel);
      } else {
        hash.update(readFileSync(path));
      }
    }
  };

  walk(dir);

  return hash.digest('hex');
}

export const isSkillName = (name: string) => name.length <= 64 && NAME.test(name);

/** Total size and file count of a folder, refusing symlinks (a skill must not point outside itself). */
export function measure(dir: string): { bytes: number; files: number } {
  let bytes = 0;
  let files = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isSymbolicLink()) {
      throw new Error(copy.system.skills.folderLink(e.name));
    }

    if (e.isDirectory()) {
      const measured = measure(path);
      bytes += measured.bytes;
      files += measured.files;
    } else {
      bytes += statSync(path).size;
      files++;
    }
  }

  return { bytes, files };
}

/**
 * Skills the agent can use. User skills live in app data and follow you between folders; project skills live in the
 * open folder under `.pengy/skills` and travel with it. Which ones are on is a user setting.
 */
/** Why a skill folder has no usable header. */
export function missingMetaReason(file: string): string {
  return existsSync(file) ? copy.system.skills.needsHeader : copy.system.skills.noSkillFile;
}

/** The skills there are, and reading them. */
/** A skill file's header, or null when there is no file or it cannot be read. */
function headerOf(file: string, source: 'user' | 'project'): ReturnType<typeof parseSkillMetadata> {
  try {
    return existsSync(file) ? parseSkillMetadata(file, source) : null;
  } catch {
    return null;
  }
}

/** What the skill library asks of the app. */
export interface SkillHost {
  getWorkspace: () => string | null;
  /** Whether a project's folder is on this machine and the user's. The skills of one that is not are neither read nor changed here. Left out, every folder is. */
  isFolderHere?: (folder: string) => boolean;
  getDisabled: () => string[];
  setDisabled: (ids: string[]) => void;
  /** Skills that installed plugins bring, and whether each plugin is on. */
  plugins?: () => { items: PluginSkill[]; enabled: (folder: string) => boolean };
  /** The folder of skills that ship with the app. */
  builtinDir?: string;
  /** Where the user's own skills are kept. Left out, the folder is all there is. */
  files?: UserFiles;
}

export class SkillLibrary {
  /** A skill was added, removed or switched: agents built before now carry the old set. */
  readonly changed = new Changed();

  protected githubDir: string;

  protected githubFile: TextFile;

  private readonly folders: UserFolders | undefined;

  protected githubSources: Record<string, GithubSource>;

  protected stagedGithub = new Map<string, StagedGithubSkill>();

  protected getWorkspace: () => string | null;

  protected isFolderHere: (folder: string) => boolean;

  protected getDisabled: () => string[];

  protected setDisabled: (ids: string[]) => void;

  private plugins: NonNullable<SkillHost['plugins']>;

  readonly builtinDir: string | undefined;

  constructor(
    readonly userDir: string,
    { getWorkspace, isFolderHere = () => true, getDisabled, setDisabled, plugins = () => ({ items: [], enabled: () => false }), builtinDir, files }: SkillHost,
    protected net: Net = realNet
  ) {
    this.getWorkspace = getWorkspace;
    this.isFolderHere = isFolderHere;
    this.getDisabled = getDisabled;
    this.setDisabled = setDisabled;
    this.plugins = plugins;
    this.builtinDir = builtinDir;
    mkdirSync(userDir, { recursive: true });
    this.githubDir = join(userDir, 'github');
    this.githubFile = files?.texts.file('skills/github-sources.json') ?? diskFile(join(userDir, 'github-sources.json'));
    this.folders = files?.folders;
    mkdirSync(this.githubDir, { recursive: true });
    this.githubSources = this.readGithubSources();
  }

  private readGithubSources(): Record<string, GithubSource> {
    const sources = parseJson<unknown>(this.githubFile.read(), {});

    return isRecord(sources) ? (sources as Record<string, GithubSource>) : {};
  }

  /** Another server changed the user's skills: their folders are up to date already. */
  reload(): void {
    this.githubSources = this.readGithubSources();
    this.changed.emit();
  }

  protected saveGithubSources(): void {
    this.githubFile.write(JSON.stringify(this.githubSources, null, 2));
  }

  /** What the user files call a skill's folder: `skills/github/review-notes`. */
  private nameOf(dir: string): string {
    return `${SKILL_FOLDERS}/${relative(this.userDir, dir).split(sep).join('/')}`;
  }

  /** Call after a skill's folder was put there. A failure undoes it, and the call it is part of hears of it. */
  protected keep(dir: string): Promise<void> {
    return this.folders?.saved(this.nameOf(dir)) ?? Promise.resolve();
  }

  protected forget(dir: string): void {
    void this.folders?.removed(this.nameOf(dir)).catch(() => undefined);
  }

  /** Where a GitHub skill came from, as `repo@ref/path`, if we recorded it. */
  private originOf(dir: string): string | undefined {
    const from = this.githubSources[dir];
    if (!from) {
      return undefined;
    }

    return `${from.repo}${from.ref ? `@${from.ref}` : ''}${from.path ? `/${from.path}` : ''}`;
  }

  private scan(dir: string, source: 'user' | 'project' | 'github' | 'builtin'): SkillInfo[] {
    if (!existsSync(dir)) {
      return [];
    }

    const out: SkillInfo[] = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.') || (source === 'user' && e.name === 'github')) {
        continue;
      }

      const md = join(dir, e.name, 'SKILL.md');
      const id = `${source}:${e.name}`;
      const disabled = this.getDisabled().includes(id);
      const meta = headerOf(md, source === 'project' ? 'project' : 'user');

      const common = {
        id,
        dir: e.name,
        name: meta?.name ?? e.name,
        description: meta?.description ?? '',
        enabled: !!meta && !disabled,
        error: meta ? undefined : missingMetaReason(md)
      };
      out.push(source === 'github' ? { ...common, source, origin: this.originOf(e.name) } : { ...common, source });
    }

    return out.sort((left, right) => left.name.localeCompare(right.name));
  }

  private pluginSkills(): SkillInfo[] {
    const { items, enabled } = this.plugins();

    return items.map((plugin) => {
      const id = `plugin:${plugin.folder}:${plugin.dir}`;

      return {
        id,
        dir: plugin.dir,
        source: 'plugin' as const,
        plugin: plugin.plugin,
        name: plugin.name,
        description: plugin.description,
        enabled: enabled(plugin.folder) && !this.getDisabled().includes(id)
      };
    });
  }

  /** The skills there are for work in `ws`: that folder's own, and yours. The open project's when not given. */
  list(ws = this.getWorkspace()): SkillInfo[] {
    return [
      ...(ws && this.isFolderHere(ws) ? this.scan(join(ws, PROJECT_SKILLS_DIR), 'project') : []),
      ...this.scan(this.userDir, 'user'),
      ...this.scan(this.githubDir, 'github'),
      ...this.pluginSkills(),
      ...(this.builtinDir ? this.scan(this.builtinDir, 'builtin') : [])
    ];
  }

  /** Paths for an agent working in `workspace`, one per enabled skill. Project skills come last, so they win over a user skill of the same name. */
  sources(workspace: string | null): string[] {
    const on = this.list(workspace).filter((skill) => skill.enabled);
    const byId = new Map(this.plugins().items.map((plugin) => [`plugin:${plugin.folder}:${plugin.dir}`, plugin]));

    // Later sources win on a name clash: the app's own first, then plugins, then yours, then the folder's.
    return [
      ...on.filter((skill) => skill.source === 'builtin').map((skill) => `${BUILTIN_SKILLS_ROUTE}${skill.dir}/`),
      ...on.filter((skill) => skill.source === 'plugin').map((skill) => `${PLUGIN_SKILLS_ROUTE}${byId.get(skill.id)!.folder}/${byId.get(skill.id)!.rel}/`),
      ...on.filter((skill) => skill.source === 'github').map((skill) => `${USER_SKILLS_ROUTE}github/${skill.dir}/`),
      ...on.filter((skill) => skill.source === 'user').map((skill) => `${USER_SKILLS_ROUTE}${skill.dir}/`),
      ...on.filter((skill) => skill.source === 'project').map((skill) => `/${PROJECT_SKILLS_DIR}/${skill.dir}/`)
    ];
  }

  toggle(id: string, enabled: boolean, ws = this.getWorkspace()) {
    const set = new Set(this.getDisabled());
    if (enabled) {
      set.delete(id);
    } else {
      set.add(id);
    }

    this.setDisabled([...set]);
    this.changed.emit();

    return this.list(ws);
  }

  /** The folder a project keeps its skills in. A link that leads out of the project is refused, so nothing outside it is written or deleted. */
  protected projectSkillsDir(ws: string): string {
    if (!this.isFolderHere(ws)) {
      throw new Error(copy.system.projects.notHere);
    }

    const dir = join(ws, PROJECT_SKILLS_DIR);
    let existing = dir;
    while (!existsSync(existing) && existing !== dirname(existing)) {
      existing = dirname(existing);
    }

    if (existsSync(ws) && !inside(realpathSync(ws), realpathSync(existing))) {
      throw new Error(copy.system.skills.unknown);
    }

    return dir;
  }

  protected pathOf(id: string, ws = this.getWorkspace()): string {
    if (id.startsWith('plugin:')) {
      throw new Error(copy.system.skills.fromPlugin);
    }

    const [source, dir] = id.split(':');
    if (!['user', 'project', 'github', 'builtin'].includes(source) || !dir || !NAME.test(dir)) {
      throw new Error(copy.system.skills.unknown);
    }

    if (source === 'project' && !ws) {
      throw new Error(copy.system.openFolderFirst);
    }

    if (source === 'builtin') {
      if (!this.builtinDir) {
        throw new Error(copy.system.skills.unknown);
      }

      return join(this.builtinDir, dir);
    }

    if (source === 'user') {
      return join(this.userDir, dir);
    }

    return source === 'github' ? join(this.githubDir, dir) : join(this.projectSkillsDir(ws!), dir);
  }

  read(id: string, ws = this.getWorkspace()): string {
    if (id.startsWith('plugin:')) {
      const plugin = this.plugins().items.find((candidate) => `plugin:${candidate.folder}:${candidate.dir}` === id);

      return plugin && existsSync(plugin.file) ? readFileSync(plugin.file, 'utf8').slice(0, 20_000) : '';
    }

    const skillFile = join(this.pathOf(id, ws), 'SKILL.md');

    return existsSync(skillFile) ? readFileSync(skillFile, 'utf8').slice(0, 20_000) : '';
  }
}
