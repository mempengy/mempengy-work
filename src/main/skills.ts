import { createHash, randomUUID } from 'node:crypto';
import { Changed } from './changes';
import { execFile } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { parseSkillMetadata } from 'deepagents';
import type { GithubSkillPreview, SkillInfo } from '../shared/ipc';
import { PLUGIN_SKILLS_ROUTE, realNet, type Net, type PluginSkill } from './plugins';
import { readJson, writeJson } from './json-file';
import { copy, theme } from '../themes/active';

/** Where the agent sees skills: user ones through a route into app data, project ones inside the workspace. */
export const USER_SKILLS_ROUTE = '/skills/user/';
export const PROJECT_SKILLS_DIR = '.pengy/skills';

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 500;
const MAX_REPOSITORY = 80 * 1024 * 1024;
const run = promisify(execFile);
const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;

type GithubSource = { repo: string; ref?: string; path?: string; fingerprint: string; installedAt: number };
type StagedGithubSkill = { dir: string; skillDir: string; source: Omit<GithubSource, 'installedAt'>; preview: GithubSkillPreview; at: number };

const inside = (root: string, p: string) => {
  const r = relative(resolve(root), resolve(p));

  return r === '' || (!r.startsWith('..') && !r.startsWith(sep) && !/^[A-Za-z]:/.test(r));
};

function removeLinks(dir: string) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) {
      rmSync(p, { recursive: true, force: true });
    } else if (e.isDirectory()) {
      removeLinks(p);
    }
  }
}

function fingerprint(dir: string): string {
  const hash = createHash('sha256');
  const walk = (root: string, prefix = '') => {
    for (const e of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(root, e.name);
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isSymbolicLink()) {
        throw new Error(copy.system.skills.hasLink);
      }

      hash.update(rel);
      if (e.isDirectory()) {
        walk(p, rel);
      } else {
        hash.update(readFileSync(p));
      }
    }
  };

  walk(dir);

  return hash.digest('hex');
}

export const isSkillName = (n: string) => n.length <= 64 && NAME.test(n);

/** Total size and file count of a folder, refusing symlinks (a skill must not point outside itself). */
function measure(dir: string): { bytes: number; files: number } {
  let bytes = 0;
  let files = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) {
      throw new Error(copy.system.skills.folderLink(e.name));
    }

    if (e.isDirectory()) {
      const m = measure(p);
      bytes += m.bytes;
      files += m.files;
    } else {
      bytes += statSync(p).size;
      files++;
    }
  }

  return { bytes, files };
}

/**
 * Skills the agent can use. User skills live in app data and follow you between folders; project skills live in the
 * open folder under `.pengy/skills` and travel with it. Which ones are on is a user setting.
 */
export class SkillStore {
  /** A skill was added, removed or switched: agents built before now carry the old set. */
  readonly changed = new Changed();
  private githubDir: string;
  private githubFile: string;
  private githubSources: Record<string, GithubSource>;
  private stagedGithub = new Map<string, StagedGithubSkill>();

  constructor(
    readonly userDir: string,
    private getWorkspace: () => string | null,
    private getDisabled: () => string[],
    private setDisabled: (ids: string[]) => void,
    /** Skills that installed plugins bring, and whether each plugin is on. */
    private plugins: () => { items: PluginSkill[]; enabled: (folder: string) => boolean } = () => ({ items: [], enabled: () => false }),
    private net: Net = realNet
  ) {
    mkdirSync(userDir, { recursive: true });
    this.githubDir = join(userDir, 'github');
    this.githubFile = join(userDir, 'github-sources.json');
    mkdirSync(this.githubDir, { recursive: true });
    const data = readJson<any>(this.githubFile, {});
    this.githubSources = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  }

  /** Where a GitHub skill came from, as `repo@ref/path`, if we recorded it. */
  private originOf(dir: string): string | undefined {
    const from = this.githubSources[dir];
    if (!from) {
      return undefined;
    }

    return `${from.repo}${from.ref ? `@${from.ref}` : ''}${from.path ? `/${from.path}` : ''}`;
  }

  private scan(dir: string, source: 'user' | 'project' | 'github'): SkillInfo[] {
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
      let meta: ReturnType<typeof parseSkillMetadata> = null;
      try {
        if (existsSync(md)) {
          meta = parseSkillMetadata(md, source === 'github' ? 'user' : source);
        }
      } catch {
        meta = null;
      }

      const common = {
        id,
        dir: e.name,
        name: meta?.name ?? e.name,
        description: meta?.description ?? '',
        enabled: !!meta && !disabled,
        error: meta ? undefined : existsSync(md) ? copy.system.skills.needsHeader : copy.system.skills.noSkillFile
      };
      out.push(source === 'github' ? { ...common, source, origin: this.originOf(e.name) } : { ...common, source });
    }

    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  private pluginSkills(): SkillInfo[] {
    const { items, enabled } = this.plugins();

    return items.map((k) => {
      const id = `plugin:${k.folder}:${k.dir}`;

      return {
        id,
        dir: k.dir,
        source: 'plugin' as const,
        plugin: k.plugin,
        name: k.name,
        description: k.description,
        enabled: enabled(k.folder) && !this.getDisabled().includes(id)
      };
    });
  }

  /** The skills there are for work in `ws`: that folder's own, and yours. The open project's when not given. */
  list(ws = this.getWorkspace()): SkillInfo[] {
    return [
      ...(ws ? this.scan(join(ws, PROJECT_SKILLS_DIR), 'project') : []),
      ...this.scan(this.userDir, 'user'),
      ...this.scan(this.githubDir, 'github'),
      ...this.pluginSkills()
    ];
  }

  /** Paths for an agent working in `workspace`, one per enabled skill. Project skills come last, so they win over a user skill of the same name. */
  sources(workspace: string | null): string[] {
    const on = this.list(workspace).filter((s) => s.enabled);
    const byId = new Map(this.plugins().items.map((k) => [`plugin:${k.folder}:${k.dir}`, k]));

    // Later sources win on a name clash: plugins first, then yours, then the folder's.
    return [
      ...on.filter((s) => s.source === 'plugin').map((s) => `${PLUGIN_SKILLS_ROUTE}${byId.get(s.id)!.folder}/${byId.get(s.id)!.rel}/`),
      ...on.filter((s) => s.source === 'github').map((s) => `${USER_SKILLS_ROUTE}github/${s.dir}/`),
      ...on.filter((s) => s.source === 'user').map((s) => `${USER_SKILLS_ROUTE}${s.dir}/`),
      ...on.filter((s) => s.source === 'project').map((s) => `/${PROJECT_SKILLS_DIR}/${s.dir}/`)
    ];
  }

  toggle(id: string, enabled: boolean) {
    const set = new Set(this.getDisabled());
    if (enabled) {
      set.delete(id);
    } else {
      set.add(id);
    }

    this.setDisabled([...set]);
    this.changed.emit();

    return this.list();
  }

  private pathOf(id: string): string {
    if (id.startsWith('plugin:')) {
      throw new Error(copy.system.skills.fromPlugin);
    }

    const [source, dir] = id.split(':');
    const ws = this.getWorkspace();
    if (!['user', 'project', 'github'].includes(source) || !dir || !NAME.test(dir)) {
      throw new Error(copy.system.skills.unknown);
    }

    if (source === 'project' && !ws) {
      throw new Error(copy.system.openFolderFirst);
    }

    return source === 'user' ? join(this.userDir, dir) : source === 'github' ? join(this.githubDir, dir) : join(ws!, PROJECT_SKILLS_DIR, dir);
  }

  read(id: string): string {
    if (id.startsWith('plugin:')) {
      const k = this.plugins().items.find((x) => `plugin:${x.folder}:${x.dir}` === id);

      return k && existsSync(k.file) ? readFileSync(k.file, 'utf8').slice(0, 20_000) : '';
    }

    const f = join(this.pathOf(id), 'SKILL.md');

    return existsSync(f) ? readFileSync(f, 'utf8').slice(0, 20_000) : '';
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

    const m = measure(from);
    if (m.bytes > MAX_BYTES || m.files > MAX_FILES) {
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

  private cleanStagedGithub() {
    const cutoff = Date.now() - 15 * 60_000;
    for (const [key, staged] of this.stagedGithub) {
      if (staged.at < cutoff) {
        rmSync(staged.dir, { recursive: true, force: true });
        this.stagedGithub.delete(key);
      }
    }
  }

  private parseGithubInput(repoInput: string, refInput?: string, pathInput?: string) {
    const raw = repoInput.trim();
    const url = /^https:\/\/github\.com\//i.test(raw) ? new URL(raw) : null;
    const parts = url?.pathname.split('/').filter(Boolean) ?? [];
    const repo = url ? (parts.length >= 2 ? `${parts[0]}/${parts[1].replace(/\.git$/, '')}` : '') : raw;
    if (!REPO.test(repo)) {
      throw new Error(copy.system.skills.github.enterRepo);
    }

    let ref = refInput?.trim() || undefined;
    let path = pathInput?.trim().replace(/^\/+|\/+$/g, '') || undefined;
    if (url && parts[2] === 'tree') {
      const treeParts = parts.slice(3);
      if (!ref && treeParts.length) {
        ref = treeParts.shift();
        if (!path && treeParts.length) {
          path = treeParts.join('/');
        }
      } else if (ref) {
        const refParts = ref.split('/');
        const hasRefPrefix = treeParts.slice(0, refParts.length).join('/') === ref;
        const afterRef = hasRefPrefix ? treeParts.slice(refParts.length) : treeParts.slice(1);
        if (!path && afterRef.length) {
          path = afterRef.join('/');
        }
      }
    }

    if (ref && (ref.length > 128 || !/^[A-Za-z0-9._/-]+$/.test(ref) || ref.includes('..'))) {
      throw new Error(copy.system.skills.github.badRef);
    }

    if (path && (isAbsolute(path) || path.includes('\\') || path.split('/').some((p) => p === '..' || p === '.'))) {
      throw new Error(copy.system.skills.github.relativePath);
    }

    return { repo, ref, path };
  }

  private async fetchGithub(repo: string, ref?: string) {
    const holder = mkdtempSync(join(tmpdir(), 'pengy-skill-'));
    const archive = join(holder, 'repo.tgz');
    const extracted = join(holder, 'repo');
    mkdirSync(extracted);
    try {
      const encodedRepo = repo.split('/').map(encodeURIComponent).join('/');
      await this.net.download(`https://codeload.github.com/${encodedRepo}/tar.gz/${encodeURIComponent(ref ?? 'HEAD')}`, archive, MAX_REPOSITORY);
      const { stdout } = await run('tar', ['-tzf', archive], { maxBuffer: 8 * 1024 * 1024, timeout: 60_000 });
      const entries = stdout.split('\n').filter(Boolean);
      if (entries.length > 20_000 || entries.some((p) => isAbsolute(p) || p.split('/').some((part) => part === '..'))) {
        throw new Error(copy.system.skills.github.badPath);
      }

      await run('tar', ['-xzf', archive, '-C', extracted], { maxBuffer: 2 * 1024 * 1024, timeout: 60_000 });
      removeLinks(extracted);
      const roots = readdirSync(extracted, { withFileTypes: true }).filter((e) => e.isDirectory());
      const root = roots.length === 1 ? join(extracted, roots[0].name) : extracted;

      return { holder, root };
    } catch (e) {
      rmSync(holder, { recursive: true, force: true });
      throw e;
    }
  }

  private chooseGithubSkill(root: string, path?: string) {
    if (path) {
      const selected = resolve(root, path);
      if (!inside(root, selected) || !existsSync(join(selected, 'SKILL.md'))) {
        throw new Error(copy.system.skills.github.noSkillInFolder);
      }

      return selected;
    }

    if (existsSync(join(root, 'SKILL.md'))) {
      return root;
    }

    const found: string[] = [];
    const walk = (dir: string, depth: number) => {
      if (depth > 5 || found.length > 1) {
        return;
      }

      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name.startsWith('.') || e.name === 'node_modules') {
          continue;
        }

        const p = join(dir, e.name);
        if (e.isDirectory()) {
          walk(p, depth + 1);
        } else if (e.name === 'SKILL.md') {
          found.push(dir);
        }
      }
    };

    walk(root, 0);
    if (found.length === 1) {
      return found[0];
    }

    if (found.length > 1) {
      throw new Error(copy.system.skills.github.multiple);
    }

    throw new Error(copy.system.skills.github.none);
  }

  async previewGithub(repoInput: string, refInput?: string, pathInput?: string): Promise<GithubSkillPreview> {
    this.cleanStagedGithub();
    const source = this.parseGithubInput(repoInput, refInput, pathInput);
    const { holder, root } = await this.fetchGithub(source.repo, source.ref);
    let stagedDir: string | undefined;
    try {
      const skillDir = this.chooseGithubSkill(root, source.path);
      const measured = measure(skillDir);
      if (measured.bytes > MAX_BYTES || measured.files > MAX_FILES) {
        throw new Error(copy.system.skills.github.tooLarge(MAX_FILES));
      }

      const meta = parseSkillMetadata(join(skillDir, 'SKILL.md'), 'user');
      if (!meta || !isSkillName(meta.name)) {
        throw new Error(copy.system.skills.github.needsName);
      }

      const key = randomUUID();
      const fp = fingerprint(skillDir);
      const preview: GithubSkillPreview = {
        key,
        repo: source.repo,
        ...(source.ref ? { ref: source.ref } : {}),
        ...(source.path ? { path: source.path } : {}),
        name: meta.name,
        description: meta.description,
        files: measured.files,
        fingerprint: fp
      };
      stagedDir = join(tmpdir(), `pengy-skill-stage-${key}`);
      mkdirSync(stagedDir);
      cpSync(skillDir, join(stagedDir, 'skill'), { recursive: true, dereference: false });
      const stagedSkill = join(stagedDir, 'skill');
      const stagedSource = { ...source, fingerprint: fp };
      this.stagedGithub.set(key, { dir: stagedDir, skillDir: stagedSkill, source: stagedSource, preview, at: Date.now() });

      return preview;
    } catch (e) {
      if (stagedDir) {
        rmSync(stagedDir, { recursive: true, force: true });
      }

      throw e;
    } finally {
      rmSync(holder, { recursive: true, force: true });
    }
  }

  installGithub(key: string, expectedFingerprint: string) {
    this.cleanStagedGithub();
    const staged = this.stagedGithub.get(key);
    if (!staged || staged.preview.fingerprint !== expectedFingerprint) {
      throw new Error(copy.system.skills.github.reviewAgain);
    }

    const measured = measure(staged.skillDir);
    if (measured.bytes > MAX_BYTES || measured.files > MAX_FILES || fingerprint(staged.skillDir) !== expectedFingerprint) {
      throw new Error(copy.system.skills.github.changed);
    }

    const dir = staged.preview.name;
    const dest = join(this.githubDir, dir);
    if (existsSync(dest)) {
      throw new Error(copy.system.skills.github.exists(dir));
    }

    cpSync(staged.skillDir, dest, { recursive: true, dereference: false });
    const previous = this.githubSources[dir];
    this.githubSources[dir] = { ...staged.source, installedAt: Date.now() };
    try {
      writeJson(this.githubFile, this.githubSources, { pretty: true });
    } catch (e) {
      rmSync(dest, { recursive: true, force: true });
      if (previous) {
        this.githubSources[dir] = previous;
      } else {
        delete this.githubSources[dir];
      }

      rmSync(`${this.githubFile}.tmp`, { force: true });
      throw e;
    }

    rmSync(staged.dir, { recursive: true, force: true });
    this.stagedGithub.delete(key);
    this.changed.emit();

    return this.list();
  }

  discardGithub(key: string) {
    const staged = this.stagedGithub.get(key);
    if (!staged) {
      return;
    }

    rmSync(staged.dir, { recursive: true, force: true });
    this.stagedGithub.delete(key);
  }

  create(name: string, description: string, body: string, where: 'user' | 'project' = 'user') {
    const n = name.trim();
    if (!isSkillName(n)) {
      throw new Error(copy.system.skills.nameRule);
    }

    const d = description.trim().replace(/\s+/g, ' ');
    if (!d) {
      throw new Error(copy.system.skills.describe);
    }

    if (d.length > 1024) {
      throw new Error(copy.system.skills.descriptionLimit);
    }

    const ws = this.getWorkspace();
    if (where === 'project' && !ws) {
      throw new Error(copy.system.openFolderFirst);
    }

    const dir = where === 'user' ? join(this.userDir, n) : join(ws!, PROJECT_SKILLS_DIR, n);
    if (existsSync(dir)) {
      throw new Error(copy.system.skills.nameTaken(n));
    }

    mkdirSync(dir, { recursive: true });
    const q = JSON.stringify(d); // a JSON string is a valid YAML string
    writeFileSync(
      join(dir, 'SKILL.md'),
      `---\nname: ${n}\ndescription: ${q}\n---\n\n${body.trim() || `# ${n}\n\nSteps for ${theme.brand.shortName} to follow.`}\n`
    );
    this.changed.emit();

    return this.list();
  }

  remove(id: string) {
    const dir = this.pathOf(id);
    if (!existsSync(dir)) {
      return this.list();
    }

    rmSync(dir, { recursive: true, force: true });
    if (id.startsWith('github:')) {
      delete this.githubSources[id.slice('github:'.length)];
      writeJson(this.githubFile, this.githubSources, { pretty: true });
    }

    this.setDisabled(this.getDisabled().filter((x) => x !== id));
    this.changed.emit();

    return this.list();
  }
}
