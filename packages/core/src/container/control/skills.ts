// The user's skills as a window changes them, over the archives: what `SkillStore` does with folders where there is a machine.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, posix } from 'node:path';
import { copy } from '@mempengy/themes/active';
import type { SkillInfo } from '@mempengy/shared/ipc';
import { readArchive, writeArchive, type ArchivedFile } from '../../archive-files';
import type { SkillsAtRest } from '../../ipc/extensions';
import type { Settings } from '../../settings';
import { skillFromUpload } from '../../skills-file';
import { assertSkillText, MAX_BYTES, MAX_FILES, MAX_SKILL_READ, missingMetaReason, newSkillText, parseSkillText } from '../../skills-library';
import { ARCHIVE_LIMITS } from '../protocol';
import type { UserArchives } from './archives';
import { textOf, type ExtensionReader, type KeptPlugin, type KeptSkill } from './extension-index';

const SKILL_FILE = 'SKILL.md';

/** A skill that ships with the app. */
export interface BuiltinSkill {
  dir: string;
  text: string;
}

export function readBuiltinSkills(builtinDir: string | undefined): BuiltinSkill[] {
  if (!builtinDir || !existsSync(builtinDir)) {
    return [];
  }

  return readdirSync(builtinDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(builtinDir, entry.name, SKILL_FILE)))
    .map((entry) => ({ dir: entry.name, text: readFileSync(join(builtinDir, entry.name, SKILL_FILE), 'utf8') }));
}

export interface ControlSkillParts {
  ownerId: string;
  archives: UserArchives;
  reader: ExtensionReader;
  settings: Pick<Settings, 'disabledSkills' | 'setDisabledSkills'>;
  builtins: readonly BuiltinSkill[];
}

/** A plugin's skills: the folders its record names that hold one. */
function skillsOfPlugin({ record, files }: KeptPlugin) {
  return record.skills.flatMap((path) => {
    const text = textOf(files, posix.join(path, SKILL_FILE));
    const header = text === undefined ? null : parseSkillText(text);

    return header ? [{ id: `plugin:${record.folder}:${basename(path)}`, dir: basename(path), text: text!, header }] : [];
  });
}

const byName = (first: SkillInfo, second: SkillInfo) => first.name.localeCompare(second.name);

/** A project's skills are files of the project: they are not here. */
export class ControlSkills implements SkillsAtRest {
  constructor(private readonly parts: ControlSkillParts) {}

  private kept(source: 'user' | 'builtin' | 'github', dir: string, text: string, origin?: string): SkillInfo {
    const header = parseSkillText(text);

    return {
      id: `${source}:${dir}`,
      dir,
      source,
      ...(source === 'github' ? { origin } : {}),
      name: header?.name ?? dir,
      description: header?.description ?? '',
      enabled: !!header && !this.parts.settings.disabledSkills.includes(`${source}:${dir}`),
      error: header ? undefined : missingMetaReason(SKILL_FILE)
    };
  }

  private fromPlugins(): SkillInfo[] {
    const disabled = this.parts.settings.disabledSkills;

    return this.parts.reader.current.plugins.flatMap((plugin) =>
      skillsOfPlugin(plugin).map(({ id, dir, header }) => ({
        id,
        dir,
        source: 'plugin' as const,
        plugin: plugin.record.displayName ?? plugin.record.name,
        name: header.name,
        description: header.description,
        enabled: plugin.record.enabled && !disabled.includes(id)
      }))
    );
  }

  list(): SkillInfo[] {
    const own = this.parts.reader.current.skills.map((skill) => this.kept('user', skill.name, skill.text));
    const builtin = this.parts.builtins.map((skill) => this.kept('builtin', skill.dir, skill.text));

    const github = this.parts.reader.current.githubSkills.map((skill) => this.kept('github', skill.name, skill.text, skill.origin));

    return [...own.sort(byName), ...github.sort(byName), ...this.fromPlugins(), ...builtin.sort(byName)];
  }

  read(id: string): string {
    const [source, dir] = id.split(':');
    let text: string | undefined;
    if (source === 'plugin') {
      text = this.parts.reader.current.plugins.flatMap(skillsOfPlugin).find((skill) => skill.id === id)?.text ?? '';
    } else if (source === 'user') {
      text = this.own(dir)?.text;
    } else if (source === 'github') {
      text = this.fromGithub(dir)?.text;
    } else if (source === 'builtin') {
      text = this.parts.builtins.find((skill) => skill.dir === dir)?.text;
    }

    if (text === undefined) {
      throw new Error(copy.system.skills.unknown);
    }

    return text.slice(0, MAX_SKILL_READ);
  }

  toggle(id: string, isEnabled: boolean): SkillInfo[] {
    const disabled = new Set(this.parts.settings.disabledSkills);
    if (isEnabled) {
      disabled.delete(id);
    } else {
      disabled.add(id);
    }

    this.parts.settings.setDisabledSkills([...disabled]);

    return this.list();
  }

  async create(name: string, description: string, body: string, place: 'user' | 'project'): Promise<SkillInfo[]> {
    if (place !== 'user') {
      throw new Error(copy.system.openFolderFirst);
    }

    const skill = newSkillText(name, description, body);
    this.assertNew(skill.name, copy.system.skills.nameTaken(skill.name));

    return this.keep(skill.name, [[SKILL_FILE, { content: Buffer.from(skill.text), isExecutable: false }]]);
  }

  async importFile(fileName: string, bytes: Uint8Array): Promise<SkillInfo[]> {
    const { name, files } = await skillFromUpload(fileName, bytes);
    this.assertNew(name, copy.system.skills.exists(name));

    return this.keep(name, files);
  }

  /** Replaces the file of one of the user's own skills, and keeps what else its folder holds. */
  async save(id: string, text: string): Promise<SkillInfo[]> {
    const [source, dir] = id.split(':');
    const skill = source === 'user' ? this.own(dir) : undefined;
    const archive = skill && (await this.parts.archives.read(this.parts.ownerId, skill.hash));
    if (!skill || !archive) {
      throw new Error(copy.system.skills.unknown);
    }

    assertSkillText(text);
    const { files } = await readArchive(archive, ARCHIVE_LIMITS);
    files.set(SKILL_FILE, { content: Buffer.from(text), isExecutable: false });

    return this.keep(skill.name, files);
  }

  async remove(id: string): Promise<SkillInfo[]> {
    const [source, dir] = id.split(':');
    if (source === 'builtin') {
      throw new Error(copy.system.skills.builtIn);
    }

    if (source === 'plugin') {
      throw new Error(copy.system.skills.fromPlugin);
    }

    const kind = source === 'github' ? 'githubSkill' : 'skill';
    const isKept = (source === 'user' && !!this.own(dir)) || (source === 'github' && !!this.fromGithub(dir));
    if (!isKept) {
      return this.list();
    }

    await this.parts.archives.remove(this.parts.ownerId, kind, dir);
    const { disabledSkills } = this.parts.settings;
    if (disabledSkills.includes(id)) {
      this.parts.settings.setDisabledSkills(disabledSkills.filter((disabled) => disabled !== id));
    }

    await this.parts.reader.load();

    return this.list();
  }

  /** Nothing is fetched here, so nothing waits to be installed or dropped. */
  discardGithub(): void {}

  stagedGithubSkill(): null {
    return null;
  }

  private own(name: string): KeptSkill | undefined {
    return this.parts.reader.current.skills.find((skill) => skill.name === name);
  }

  private fromGithub(name: string): KeptSkill | undefined {
    return this.parts.reader.current.githubSkills.find((skill) => skill.name === name);
  }

  private assertNew(name: string, message: string): void {
    if (this.own(name)) {
      throw new Error(message);
    }
  }

  private async keep(name: string, files: Iterable<[string, ArchivedFile]>): Promise<SkillInfo[]> {
    const archive = await writeArchive(files, { unpackedBytes: MAX_BYTES, files: MAX_FILES });
    await this.parts.archives.put(this.parts.ownerId, 'skill', name, archive);
    await this.parts.reader.load();

    return this.list();
  }
}
