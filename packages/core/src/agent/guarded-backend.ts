import { FilesystemBackend } from 'deepagents';
import { chmod, copyFile, lstat, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { inGitDir } from '@mempengy/shared/sensitive-paths';
import { readFileSync, statSync } from 'node:fs';
import { currentFileVersion, noteFile, staleMessage } from './file-stamps';
import { duplicateHint, notFoundHint } from './tools/edit-hints';

export const UNPAGED_READ_THRESHOLD = 300;
export const UNPAGED_READ_LIMIT = 250;
const MAX_COUNT_BYTES = 2 * 1024 * 1024;

const GIT_REFUSAL = (path: string) => `'${path}' is inside .git, which the file tools never write. Use the git tools to read history.`;

const COPY_PREFIX = '.pengy-';
const LEFTOVER_AGE_MS = 60_000;

/** A process killed between making a copy and swapping it in leaves the copy behind. Copies of this file that nothing has touched for a minute are removed. */
async function sweepLeftovers(target: string): Promise<void> {
  try {
    const suffix = `-${basename(target)}`;
    const names = await readdir(dirname(target));
    const copies = names.filter((name) => name.startsWith(COPY_PREFIX) && name.endsWith(suffix));
    for (const name of copies) {
      const path = join(dirname(target), name);
      const { mtimeMs } = await stat(path);
      if (Date.now() - mtimeMs > LEFTOVER_AGE_MS) {
        await rm(path, { force: true });
      }
    }
  } catch {
    // The folder cannot be listed or the copy is already gone: nothing to sweep.
  }
}

function countLines(abs: string): number | null {
  try {
    const stats = statSync(abs);
    if (!stats.isFile() || stats.size > MAX_COUNT_BYTES) {
      return null;
    }

    const text = readFileSync(abs, 'utf8');
    if (!text) {
      return 0;
    }

    let lines = 1;
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) {
        lines++;
      }
    }

    return text.endsWith('\n') ? lines - 1 : lines;
  } catch {
    return null;
  }
}

const READ_ONLY = 'This folder is read-only in this chat. Change files in the main folder only.';

function hinterFor(error: string) {
  if (/not found in file/i.test(error)) {
    return notFoundHint;
  }

  return /appears \d+ times|multiple times/i.test(error) ? duplicateHint : null;
}

/**
 * The workspace file backend with one more rule: an edit or an overwrite of a file that changed since the agent last read it
 * is refused. Everything else is the stock backend, which already confines paths to the workspace.
 */
export class GuardedFilesystemBackend extends FilesystemBackend {
  private root: string;
  private readOnly: boolean;
  private refusal: string;

  constructor(opts: { rootDir: string; virtualMode?: boolean; readOnly?: boolean; refusal?: string }) {
    super(opts);
    this.root = resolve(opts.rootDir);
    this.readOnly = !!opts.readOnly;
    this.refusal = opts.refusal ?? READ_ONLY;
  }

  async delete(filePath: string) {
    if (this.readOnly) {
      return { error: this.refusal };
    }

    if (inGitDir(filePath)) {
      return { error: GIT_REFUSAL(filePath) };
    }

    return super.delete(filePath);
  }

  /** Why an edit of this file would be refused because it changed since this chat last read it, or null when it is fine to edit. */
  async checkFresh(filePath: string): Promise<string | null> {
    return staleMessage(this.real(filePath), filePath);
  }

  /** The size of a file, or null when there is nothing there. A path that leaves the folder, by `..` or by a link, throws, as the other operations do. */
  async stat(filePath: string): Promise<{ size: number; isDirectory: boolean } | null> {
    try {
      const found = await stat(await this.confinedReal(filePath));

      return { size: found.size, isDirectory: found.isDirectory() };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') {
        return null;
      }

      throw error;
    }
  }

  /** The real path of a file that exists, after links are followed. Throws when the path or a link leaves the folder. */
  private async confinedReal(filePath: string): Promise<string> {
    const real = await realpath(this.resolvePath(filePath));
    const rootReal = await realpath(this.root);
    if (rootReal !== sep && real !== rootReal && !real.startsWith(rootReal + sep)) {
      throw new Error(`Path '${filePath}' resolves outside root directory`);
    }

    return real;
  }

  /**
   * A version of the file as this chat last saw it, or null when it never read it, the file changed, or there is nothing certain to say.
   * `thread` is the chat: the record is kept per chat, and a remote workspace has no run to read it from.
   */
  async currentVersion(filePath: string, thread: string): Promise<string | null> {
    if (inGitDir(filePath)) {
      return null;
    }

    try {
      await this.confinedReal(filePath);
    } catch {
      return null;
    }

    return currentFileVersion(this.real(filePath), thread);
  }

  /** A listing of a folder that does not exist is an error, not an empty folder: the model then knows the path was wrong. */
  async ls(path: string) {
    const abs = this.real(path);
    try {
      if (!statSync(abs).isDirectory()) {
        return { error: `'${path}' is a file, not a folder. Use read_file to read it.` };
      }
    } catch {
      return { error: `'${path}' does not exist in this folder. Paths start with / and mean the folder root, for example /src.` };
    }

    return super.ls(path);
  }

  private real(path: string) {
    return resolve(this.root, path.replace(/^\/+/, ''));
  }

  async read(filePath: string, offset?: number, limit?: number) {
    const abs = this.real(filePath);
    const unpaged = (offset === undefined || offset === 0) && (limit === undefined || limit >= UNPAGED_READ_THRESHOLD);
    const total = unpaged ? countLines(abs) : null;
    const capped = total !== null && total > UNPAGED_READ_THRESHOLD;
    const out = await super.read(filePath, capped ? 0 : offset, capped ? UNPAGED_READ_LIMIT : limit);
    noteFile(abs);
    if (capped && typeof out.content === 'string') {
      const note = `\n\n[File has ${total} lines; showing lines 1-${UNPAGED_READ_LIMIT}. Use read_file with offset and limit to read specific sections.]`;

      return { ...out, content: out.content + note };
    }

    return out;
  }

  async edit(filePath: string, oldString: string, newString: string, replaceAll?: boolean) {
    if (this.readOnly) {
      return { error: this.refusal };
    }

    if (inGitDir(filePath)) {
      return { error: GIT_REFUSAL(filePath) };
    }

    const stale = staleMessage(this.real(filePath), filePath);
    if (stale) {
      return { error: stale };
    }

    const out = await this.replacing(filePath, true, (path) => super.edit(path, oldString, newString, replaceAll));
    noteFile(this.real(filePath));
    if (out.error && !/^Error: File /.test(out.error)) {
      const hint = this.editHint(filePath, oldString, out.error);
      if (hint) {
        return { ...out, error: out.error + hint };
      }
    }

    return out;
  }

  /**
   * Runs a change on a copy beside the file and swaps the copy in only when it worked, so a crash or a killed process in the middle
   * of a write leaves the file whole, as it was or as it will be, never cut short. The library changes a file in place.
   */
  private async replacing<Result extends { error?: string }>(filePath: string, isEdit: boolean, change: (path: string) => Promise<Result>): Promise<Result> {
    const target = this.real(filePath);
    await sweepLeftovers(target);
    const copyName = `${COPY_PREFIX}${randomUUID()}-${basename(target)}`;
    const copyPath = join(dirname(target), copyName);
    const shown = join(dirname(filePath), copyName);
    let mode = 0o644;
    try {
      const existing = await lstat(target);
      if (existing.isSymbolicLink()) {
        return await change(filePath);
      }

      mode = existing.mode & 0o777;
      if (isEdit) {
        await copyFile(target, copyPath);
      }
    } catch {
      // No such file yet: the library says so, or creates it, on the copy as it would on the file.
    }

    try {
      const out = await change(shown);
      if (out.error) {
        return { ...out, error: out.error.split(shown).join(filePath) };
      }

      await chmod(copyPath, mode);
      await rename(copyPath, target);

      return out;
    } finally {
      await rm(copyPath, { force: true });
    }
  }

  /** What to add to a failed edit's error so the next try can succeed, when the file shows something. */
  private editHint(filePath: string, oldString: string, error: string): string | null | undefined {
    const hinter = hinterFor(error);
    if (!hinter) {
      return null;
    }

    try {
      return hinter(readFileSync(this.real(filePath), 'utf8'), oldString);
    } catch {
      return null; // the plain error stands
    }
  }

  async write(filePath: string, content: string) {
    if (this.readOnly) {
      return { error: this.refusal };
    }

    if (inGitDir(filePath)) {
      return { error: GIT_REFUSAL(filePath) };
    }

    const stale = staleMessage(this.real(filePath), filePath);
    if (stale) {
      return { error: stale };
    }

    const out = await this.replacing(filePath, false, (path) => super.write(path, content));
    noteFile(this.real(filePath));

    return out;
  }
}
