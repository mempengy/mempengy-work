import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { parseSkillMetadata } from 'deepagents';
import type { GithubSkillPreview } from '@mempengy/shared/ipc';
import { writeJson } from './json-file';
import { copy } from '@mempengy/themes/active';
import { SkillLibrary, MAX_BYTES, MAX_FILES, MAX_REPOSITORY, run, REPO, inside, removeLinks, fingerprint, isSkillName, measure } from './skills-library';

const repoOf = (parts: string[]): string => (parts.length >= 2 ? `${parts[0]}/${parts[1].replace(/\.git$/, '')}` : '');

/** Fills in the branch and folder from the end of a `/tree/...` address, where the fields were left empty. */
function fromTreeUrl(treeParts: string[], { ref, path }: { ref?: string; path?: string }): { ref?: string; path?: string } {
  if (!ref) {
    const [first, ...rest] = treeParts;

    return { ref: first, path: path || rest.join('/') || undefined };
  }

  const refParts = ref.split('/');
  const hasRefPrefix = treeParts.slice(0, refParts.length).join('/') === ref;
  const afterRef = hasRefPrefix ? treeParts.slice(refParts.length) : treeParts.slice(1);

  return { ref, path: path || afterRef.join('/') || undefined };
}

function checkRefAndPath(ref: string | undefined, path: string | undefined) {
  if (ref && (ref.length > 128 || !/^[A-Za-z0-9._/-]+$/.test(ref) || ref.includes('..'))) {
    throw new Error(copy.system.skills.github.badRef);
  }

  if (path && (isAbsolute(path) || path.includes('\\') || path.split('/').some((part) => part === '..' || part === '.'))) {
    throw new Error(copy.system.skills.github.relativePath);
  }
}

/** Getting a skill from a GitHub repository: look first, then install what was shown. */
export class GithubSkills extends SkillLibrary {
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
    const repo = url ? repoOf(parts) : raw;
    if (!REPO.test(repo)) {
      throw new Error(copy.system.skills.github.enterRepo);
    }

    const given = { ref: refInput?.trim() || undefined, path: pathInput?.trim().replace(/^\/+|\/+$/g, '') || undefined };
    const { ref, path } = url && parts[2] === 'tree' ? fromTreeUrl(parts.slice(3), given) : given;
    checkRefAndPath(ref, path);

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
      if (entries.length > 20_000 || entries.some((path) => isAbsolute(path) || path.split('/').some((part) => part === '..'))) {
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

        const path = join(dir, e.name);
        if (e.isDirectory()) {
          walk(path, depth + 1);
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

  /** A previewed skill that waits to be installed, with its SKILL.md. */
  stagedGithubSkill(key: string): { preview: GithubSkillPreview; text: string } | null {
    this.cleanStagedGithub();
    const staged = this.stagedGithub.get(key);

    return staged ? { preview: staged.preview, text: readFileSync(join(staged.skillDir, 'SKILL.md'), 'utf8').slice(0, 20_000) } : null;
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
}
