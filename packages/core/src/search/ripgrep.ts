import { execFile } from 'node:child_process';
import { currentCallSignal } from '../call-signal';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, sep } from 'node:path';
import type { FilesQuery, FilesResult, SearchBackend, SearchResult, TextQuery } from './types';

const TIMEOUT_MS = 20_000;
const MAX_BUFFER = 16 * 1024 * 1024;

export const MAX_CHARS = 30_000;
export const DEFAULT_LIMIT = 200;
export const MAX_FILES = 500;
const COMMON = ['--color', 'never', '--no-require-git', '--hidden', '-g', '!.git', '-g', '!node_modules'];

/** The binary the `@vscode/ripgrep-<platform>-<arch>` package ships for this machine, found from the app's own folder. */
function packagedRipgrep(): string | null {
  const name = process.platform === 'win32' ? 'rg.exe' : 'rg';
  try {
    const found = createRequire(import.meta.url).resolve(`@vscode/ripgrep-${process.platform}-${process.arch}/bin/${name}`);
    // Inside an asar archive a binary cannot run; electron-builder unpacks it next to the archive.
    const unpacked = found.replace(`app.asar${sep}`, `app.asar.unpacked${sep}`);

    return [unpacked, found].find((path) => existsSync(path)) ?? null;
  } catch {
    return null;
  }
}

/** Where a bundled ripgrep binary would be: next to the app's resources when packaged, else the one from the npm package. */
export function bundledRipgrep(): string | null {
  const resources = (process as { resourcesPath?: string }).resourcesPath;
  const name = process.platform === 'win32' ? 'rg.exe' : 'rg';
  const candidates = [resources && join(resources, 'bin', name), join(process.cwd(), 'resources', 'bin', name)];

  return candidates.find((path): path is string => !!path && existsSync(path)) ?? packagedRipgrep();
}

/** 0 when the program ran cleanly, and -1 when it failed without an exit code. */
function exitCodeOf(err: unknown): number {
  if (!err) {
    return 0;
  }

  const { code } = err as { code?: unknown };

  return typeof code === 'number' ? code : -1;
}

const run = (bin: string, args: string[], cwd: string) =>
  new Promise<{ code: number; stdout: string }>((resolve, reject) => {
    execFile(bin, args, { cwd, timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: 'utf8', signal: currentCallSignal() }, (err, stdout) => {
      const code = exitCodeOf(err);
      // Exit 1 means "no matches"; anything else with no output is a real failure (bad regex, missing binary, timeout).
      if (err && code !== 1 && !stdout) {
        return reject(new Error(err.message.split('\n').find((line) => line.trim() && !line.startsWith('Command failed')) ?? err.message));
      }

      resolve({ code, stdout });
    });
  });

/** Whether a ripgrep that runs exists at `bin`. */
export async function ripgrepWorks(bin: string): Promise<boolean> {
  try {
    const { stdout } = await run(bin, ['--version'], process.cwd());

    return stdout.startsWith('ripgrep');
  } catch {
    return false;
  }
}

/** Search with ripgrep: it honors .gitignore (even outside a git repository), skips .git and node_modules, and is fast on large trees. */
export class RipgrepBackend implements SearchBackend {
  readonly name = 'ripgrep';
  constructor(private bin: string) {}

  async text(root: string, query: TextQuery): Promise<SearchResult> {
    const limit = Math.max(1, Math.min(query.limit ?? DEFAULT_LIMIT, 1000));
    const args = ['--line-number', '--with-filename', '--heading', '--max-columns', '300', '--max-columns-preview', ...COMMON];
    if (query.ignoreCase) {
      args.push('-i');
    }

    if (query.fixed) {
      args.push('-F');
    }

    if (query.context && query.context > 0) {
      args.push('-C', String(Math.min(query.context, 10)));
    }

    if (query.glob) {
      args.push('-g', query.glob);
    }

    args.push('-e', query.pattern, '--', query.path || '.');
    const { stdout } = await run(this.bin, args, root);

    return shape(byFile(stdout), limit, query.context ?? 0);
  }

  async files(root: string, query: FilesQuery): Promise<FilesResult> {
    const args = ['--files', ...COMMON];
    if (query.glob) {
      args.push('-g', query.glob);
    }

    args.push('--', query.path || '.');
    const { stdout } = await run(this.bin, args, root);
    const all = stdout
      .split('\n')
      .filter(Boolean)
      .map((path) => path.replace(/^\.\//, ''))
      .sort();
    const limit = Math.min(query.limit ?? MAX_FILES, query.maxLimit ?? MAX_FILES);

    return { files: all.slice(0, limit), truncated: all.length > limit };
  }
}

function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

/**
 * ripgrep searches in parallel, so files come back in a different order on each run. This takes its grouped output (a path line, then that
 * file's `line:text` and `line-text` lines, then a blank line), puts the files in path order, and writes every line as `path:line:text`
 * (`path-line-text` for context), with `--` between files when there is context. Paths are plain relative ones: with an explicit "." ripgrep
 * prefixes them with "./", which the model and the Node backend do not use.
 */
export function byFile(stdout: string): string {
  const groups = stdout
    .split(/\n\n+/)
    .map((group) => group.replace(/^\n+|\n+$/g, '').split('\n'))
    .filter((group) => group.length > 1 || (group.length === 1 && group[0] !== ''))
    .map((group) => ({ path: group[0].replace(/^\.\//, ''), lines: group.slice(1) }))
    .sort((left, right) => compareText(left.path, right.path));
  const context = groups.some((group) => group.lines.some((line) => /^\d+-/.test(line) || line === '--'));
  const out: string[] = [];
  groups.forEach((group, i) => {
    if (context && i > 0) {
      out.push('--');
    }

    for (const line of group.lines) {
      out.push(line === '--' ? line : line.replace(/^(\d+)([:-])/, (_m, lineNumber, sep) => `${group.path}${sep}${lineNumber}${sep}`));
    }
  });

  return out.join('\n') + (out.length ? '\n' : '');
}

/** Caps the output by matching lines and characters; context lines do not count as matches. */
export function shape(stdout: string, limit: number, context: number): SearchResult {
  const lines = stdout.split('\n');
  if (lines[lines.length - 1] === '') {
    lines.pop();
  }

  const out: string[] = [];
  let matches = 0;
  let chars = 0;
  let truncated = false;
  for (const line of lines) {
    const isMatch = context === 0 || /^[^\n]*?:\d+:/.test(line);
    if (isMatch && matches >= limit) {
      truncated = true;
      break;
    }

    if (chars + line.length + 1 > MAX_CHARS) {
      truncated = true;
      break;
    }

    if (isMatch) {
      matches++;
    }

    out.push(line);
    chars += line.length + 1;
  }

  return { text: out.join('\n'), matches, truncated };
}
