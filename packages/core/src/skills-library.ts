import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { isRecord } from '@mempengy/shared/guards';
import { copy, theme } from '@mempengy/themes/active';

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

/** Where a GitHub skill came from, as `repo@ref/path`. */
export const describeOrigin = ({ repo, ref, path }: Pick<GithubSource, 'repo' | 'ref' | 'path'>) => `${repo}${ref ? `@${ref}` : ''}${path ? `/${path}` : ''}`;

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

/** How much of a skill file is shown. */
export const MAX_SKILL_READ = 20_000;

/** The name and description in a skill file's header, or nothing when it has none. As the agent reads them. */
export function parseSkillText(text: string): { name: string; description: string } | null {
  const header = /^---\s*\n([\s\S]*?)\n---\s*\n/.exec(text);
  let fields: unknown;
  try {
    fields = header ? parseYaml(header[1]) : null;
  } catch {
    return null;
  }

  if (!isRecord(fields) || !fields.name || !fields.description) {
    return null;
  }

  return { name: String(fields.name), description: String(fields.description).slice(0, 1024) };
}

/** A new skill's name and file, checked. */
export function newSkillText(name: string, description: string, body: string): { name: string; text: string } {
  const trimmedName = name.trim();
  if (!isSkillName(trimmedName)) {
    throw new Error(copy.system.skills.nameRule);
  }

  const singleLine = description.trim().replace(/\s+/g, ' ');
  if (!singleLine) {
    throw new Error(copy.system.skills.describe);
  }

  if (singleLine.length > 1024) {
    throw new Error(copy.system.skills.descriptionLimit);
  }

  const quoted = JSON.stringify(singleLine); // a JSON string is a valid YAML string
  const content = body.trim() || `# ${trimmedName}\n\nSteps for ${theme.brand.shortName} to follow.`;

  return { name: trimmedName, text: `---\nname: ${trimmedName}\ndescription: ${quoted}\n---\n\n${content}\n` };
}

/** Refuses text that would not read as a skill. */
export function assertSkillText(text: string): void {
  if (!parseSkillText(text)) {
    throw new Error(copy.system.skills.needsHeader);
  }

  if (Buffer.byteLength(text) > MAX_BYTES) {
    throw new Error(copy.system.skills.folderTooLarge(MAX_FILES));
  }
}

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

/** Why a skill folder has no usable header. */
export function missingMetaReason(file: string): string {
  return existsSync(file) ? copy.system.skills.needsHeader : copy.system.skills.noSkillFile;
}
