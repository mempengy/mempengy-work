import { cpSync, existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseSkillMetadata } from 'deepagents';
import { writeJson } from './json-file';
import { copy } from '@mempengy/themes/active';
import { GithubSkills } from './skills-github';
import { skillFromUpload } from './skills-file';
import { assertSkillText, MAX_BYTES, MAX_FILES, isSkillName, measure, newSkillText, type SkillHost } from './skills-library';

export { BUILTIN_SKILLS_ROUTE, USER_SKILLS_ROUTE, PROJECT_SKILLS_DIR, isSkillName } from './skills-library';

/** Where a new skill goes. A chat names its own folder; the plain 'project' is the one open in the window. */
type SkillPlace = 'user' | 'project' | { folder: string | null };

export class SkillStore extends GithubSkills {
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
      delete this.githubSources[id.slice('github:'.length)];
      writeJson(this.githubFile, this.githubSources, { pretty: true });
    }

    this.setDisabled(this.getDisabled().filter((disabledId) => disabledId !== id));
    this.changed.emit();

    return this.list(ws);
  }
}
