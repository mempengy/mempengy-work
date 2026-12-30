import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseSkillMetadata } from 'deepagents';
import type { GithubSkillPreview, SkillInfo } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import { Changed } from './changes';
import { PLUGIN_SKILLS_ROUTE, realNet, type Net, type PluginSkill } from './plugins';
import { skillFromUpload } from './skills-file';
import { GithubSkillInstaller } from './skills-github';
import {
  assertSkillText,
  BUILTIN_SKILLS_ROUTE,
  inside,
  isSkillName,
  MAX_BYTES,
  MAX_FILES,
  MAX_SKILL_READ,
  measure,
  missingMetaReason,
  NAME,
  newSkillText,
  PROJECT_SKILLS_DIR,
  USER_SKILLS_ROUTE
} from './skills-library';

export { BUILTIN_SKILLS_ROUTE, isSkillName, PROJECT_SKILLS_DIR, USER_SKILLS_ROUTE };

/** Where a new skill goes. A chat names its own folder; the plain 'project' is the one open in the window. */
type SkillPlace = 'user' | 'project' | { folder: string | null };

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
}

/** A skill file's header, or null when there is no file or it cannot be read. */
function headerOf(file: string, source: 'user' | 'project'): ReturnType<typeof parseSkillMetadata> {
  try {
    return existsSync(file) ? parseSkillMetadata(file, source) : null;
  } catch {
    return null;
  }
}

/**
 * Skills the agent can use. User skills live in app data and follow you between folders; project skills live in the
 * open folder under `.pengy/skills` and travel with it. Which ones are on is a user setting.
 */
export class SkillStore {
  /** A skill was added, removed or switched: agents built before now carry the old set. */
  readonly changed = new Changed();

  private readonly github: GithubSkillInstaller;
  private getWorkspace: () => string | null;
  private isFolderHere: (folder: string) => boolean;
  private getDisabled: () => string[];
  private setDisabled: (ids: string[]) => void;
  private readonly plugins: NonNullable<SkillHost['plugins']>;
  readonly builtinDir: string | undefined;

  constructor(
    readonly userDir: string,
    { getWorkspace, isFolderHere = () => true, getDisabled, setDisabled, plugins = () => ({ items: [], enabled: () => false }), builtinDir }: SkillHost,
    net: Net = realNet
  ) {
    this.getWorkspace = getWorkspace;
    this.isFolderHere = isFolderHere;
    this.getDisabled = getDisabled;
    this.setDisabled = setDisabled;
    this.plugins = plugins;
    this.builtinDir = builtinDir;
    mkdirSync(userDir, { recursive: true });
    this.github = new GithubSkillInstaller(userDir, net);
  }

  /**
   * This store as one user sees it: their open folder and the skills they switched off. The folder of skills, its GitHub records and
   * previews, and `changed` are the same objects, so nothing is read or watched twice and a change is heard by every view.
   */
  forUser({
    getWorkspace,
    isFolderHere = () => true,
    getDisabled,
    setDisabled
  }: Pick<SkillHost, 'getWorkspace' | 'isFolderHere' | 'getDisabled' | 'setDisabled'>): SkillStore {
    const view = Object.create(this) as SkillStore;
    view.getWorkspace = getWorkspace;
    view.isFolderHere = isFolderHere;
    view.getDisabled = getDisabled;
    view.setDisabled = setDisabled;

    return view;
  }

  /** The skills there are for work in `ws`: that folder's own, and yours. The open project's when not given. */
  list(ws = this.getWorkspace()): SkillInfo[] {
    return [
      ...(ws && this.isFolderHere(ws) ? this.scan(join(ws, PROJECT_SKILLS_DIR), 'project') : []),
      ...this.scan(this.userDir, 'user'),
      ...this.scan(this.github.dir, 'github'),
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

  read(id: string, ws = this.getWorkspace()): string {
    if (id.startsWith('plugin:')) {
      const plugin = this.plugins().items.find((candidate) => `plugin:${candidate.folder}:${candidate.dir}` === id);

      return plugin && existsSync(plugin.file) ? readFileSync(plugin.file, 'utf8').slice(0, MAX_SKILL_READ) : '';
    }

    const skillFile = join(this.pathOf(id, ws), 'SKILL.md');

    return existsSync(skillFile) ? readFileSync(skillFile, 'utf8').slice(0, MAX_SKILL_READ) : '';
  }

  previewGithub(repoInput: string, refInput?: string, pathInput?: string): Promise<GithubSkillPreview> {
    return this.github.preview(repoInput, refInput, pathInput);
  }

  /** A previewed skill that waits to be installed, with its SKILL.md. */
  stagedGithubSkill(key: string): { preview: GithubSkillPreview; text: string } | null {
    return this.github.stagedSkill(key);
  }

  installGithub(key: string, expectedFingerprint: string) {
    this.github.install(key, expectedFingerprint);
    this.changed.emit();

    return this.list();
  }

  discardGithub(key: string) {
    this.github.discard(key);
  }

  /** Copy a folder holding a SKILL.md into the user skills. The folder name becomes the skill's id. */
  importFolder(src: string) {
    const from = resolve(src);
    if (!existsSync(join(from, 'SKILL.md'))) {
      throw new Error(copy.system.skills.noSkillInFolder);
    }

    const dir = basename(from)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!isSkillName(dir)) {
      throw new Error(copy.system.skills.renameFolder);
    }

    if (!parseSkillMetadata(join(from, 'SKILL.md'), 'user')) {
      throw new Error(copy.system.skills.needsHeader);
    }

    if (lstatSync(from).isSymbolicLink()) {
      throw new Error(copy.system.skills.folderIsLink);
    }

    const measured = measure(from);
    if (measured.bytes > MAX_BYTES || measured.files > MAX_FILES) {
      throw new Error(copy.system.skills.folderTooLarge(MAX_FILES));
    }

    const to = join(this.userDir, dir);
    if (existsSync(to)) {
      throw new Error(copy.system.skills.exists(dir));
    }

    cpSync(from, to, { recursive: true, dereference: false });
    this.changed.emit();

    return this.list();
  }

  create(name: string, description: string, body: string, place: SkillPlace = 'user') {
    const { name: trimmedName, text } = newSkillText(name, description, body);
    const where = place === 'user' ? 'user' : 'project';
    const ws = typeof place === 'string' ? this.getWorkspace() : place.folder;
    if (where === 'project' && !ws) {
      throw new Error(copy.system.openFolderFirst);
    }

    const dir = where === 'user' ? join(this.userDir, trimmedName) : join(this.projectSkillsDir(ws!), trimmedName);
    if (existsSync(dir)) {
      throw new Error(copy.system.skills.nameTaken(trimmedName));
    }

    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), text);
    this.changed.emit();

    return this.list(ws);
  }

  /** Replaces the file of one of the user's own skills. */
  save(id: string, text: string) {
    const [source] = id.split(':');
    if (source !== 'user') {
      throw new Error(copy.system.skills.unknown);
    }

    const file = join(this.pathOf(id), 'SKILL.md');
    if (!existsSync(file)) {
      throw new Error(copy.system.skills.unknown);
    }

    assertSkillText(text);
    writeFileSync(file, text);
    this.changed.emit();

    return this.list();
  }

  /** A skill from a file the person chose: a zip of its folder, or its SKILL.md alone. */
  async importFile(fileName: string, bytes: Uint8Array) {
    const { name, files } = await skillFromUpload(fileName, bytes);
    const to = join(this.userDir, name);
    if (existsSync(to)) {
      throw new Error(copy.system.skills.exists(name));
    }

    for (const [path, { content, isExecutable }] of files) {
      mkdirSync(dirname(join(to, path)), { recursive: true });
      writeFileSync(join(to, path), content, { mode: isExecutable ? 0o755 : 0o644 });
    }

    this.changed.emit();

    return this.list();
  }

  remove(id: string, ws = this.getWorkspace()) {
    if (id.startsWith('builtin:')) {
      throw new Error(copy.system.skills.builtIn);
    }

    const dir = this.pathOf(id, ws);
    if (!existsSync(dir)) {
      return this.list(ws);
    }

    rmSync(dir, { recursive: true, force: true });
    if (id.startsWith('github:')) {
      this.github.forgetSource(id.slice('github:'.length));
    }

    this.setDisabled(this.getDisabled().filter((disabledId) => disabledId !== id));
    this.changed.emit();

    return this.list(ws);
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
      out.push(source === 'github' ? { ...common, source, origin: this.github.originOf(e.name) } : { ...common, source });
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

  /** The folder a project keeps its skills in. A link that leads out of the project is refused, so nothing outside it is written or deleted. */
  private projectSkillsDir(ws: string): string {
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

  private pathOf(id: string, ws = this.getWorkspace()): string {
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

    return source === 'github' ? join(this.github.dir, dir) : join(this.projectSkillsDir(ws!), dir);
  }
}
