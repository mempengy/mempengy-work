import { execFile } from 'node:child_process';
import { currentCallSignal } from '../call-signal';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join, sep } from 'node:path';
import { MAX_CHARS } from './ripgrep';
import type { AstQuery, AstSearchResult } from './types';
import { OUTLINE_BY_EXT } from './outline-kinds';

const TIMEOUT_MS = 20_000;
const MAX_BUFFER = 16 * 1024 * 1024;

export const AST_DEFAULT_LIMIT = 100;
export const AST_MAX_LIMIT = 500;
const MAX_LINE_CHARS = 300;
const MAX_SNIPPET_LINES = 8;

function platformPackages(): string[] {
  const { platform, arch } = process;
  if (platform === 'darwin') {
    return [`@ast-grep/cli-darwin-${arch}`];
  }

  if (platform === 'win32') {
    return [`@ast-grep/cli-win32-${arch}-msvc`];
  }

  if (platform === 'linux') {
    return [`@ast-grep/cli-linux-${arch}-gnu`, `@ast-grep/cli-linux-${arch}-musl`];
  }

  return [];
}

/** The binary the `@ast-grep/cli-<platform>-<arch>` package ships for this machine, found from the app's own folder. */
function packagedAstGrep(): string | null {
  const name = process.platform === 'win32' ? 'ast-grep.exe' : 'ast-grep';
  const req = createRequire(import.meta.url);
  for (const pkg of platformPackages()) {
    try {
      const found = req.resolve(`${pkg}/${name}`);
      // Inside an asar archive a binary cannot run; electron-builder unpacks it next to the archive.
      const unpacked = found.replace(`app.asar${sep}`, `app.asar.unpacked${sep}`);
      const hit = [unpacked, found].find((path) => existsSync(path));
      if (hit) {
        return hit;
      }
    } catch {
      // Try next platform variant (e.g. musl after gnu on Linux).
    }
  }

  return null;
}

/** Where a bundled ast-grep binary would be: next to the app's resources when packaged, else the one from the npm package. */
export function bundledAstGrep(): string | null {
  const resources = (process as { resourcesPath?: string }).resourcesPath;
  const name = process.platform === 'win32' ? 'ast-grep.exe' : 'ast-grep';
  const candidates = [resources && join(resources, 'bin', name), join(process.cwd(), 'resources', 'bin', name)];

  return candidates.find((path): path is string => !!path && existsSync(path)) ?? packagedAstGrep();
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
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    execFile(bin, args, { cwd, timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: 'utf8', signal: currentCallSignal() }, (err, stdout, stderr) => {
      const code = exitCodeOf(err);
      // Exit 1 means "no matches"; anything else with no stdout is a real failure (bad lang, missing binary, timeout).
      if (err && code !== 1 && !stdout) {
        const msg =
          stderr?.split('\n').find((line) => line.trim()) ??
          err.message.split('\n').find((line) => line.trim() && !line.startsWith('Command failed')) ??
          err.message;

        return reject(new Error(msg.replace(/^error:\s*/i, '')));
      }

      resolve({ code, stdout, stderr });
    });
  });

/** Whether an ast-grep that runs exists at `bin`. Checks `--version` so Linux's `sg` (set-group) is never mistaken for ast-grep. */
export async function astGrepWorks(bin: string): Promise<boolean> {
  try {
    const { stdout } = await run(bin, ['--version'], process.cwd());

    return stdout.startsWith('ast-grep');
  } catch {
    return false;
  }
}

export interface AstMatch {
  file: string;
  /** 1-based start line. */
  startLine: number;
  /** 1-based end line. */
  endLine: number;
  /** 0-based start column, for deterministic tie-breaking. */
  startCol: number;
  /** Full source lines covered by the match. */
  lines: string;
}

interface RawMatch {
  file?: unknown;
  lines?: unknown;
  text?: unknown;
  range?: {
    start?: { line?: unknown; column?: unknown };
    end?: { line?: unknown };
  };
}

/** Parses `ast-grep run --json=stream` output into sorted matches. */
export function parseAstMatches(stdout: string): AstMatch[] {
  const out: AstMatch[] = [];
  for (const raw of stdout.split('\n')) {
    const trimmed = raw.trim();
    if (!trimmed) {
      continue;
    }

    const match = JSON.parse(trimmed) as RawMatch;
    if (typeof match.file !== 'string') {
      continue;
    }

    const startLine = typeof match.range?.start?.line === 'number' ? match.range.start.line + 1 : 1;
    const endLine = typeof match.range?.end?.line === 'number' ? match.range.end.line + 1 : startLine;
    const startCol = typeof match.range?.start?.column === 'number' ? match.range.start.column : 0;
    const lines = firstString(match.lines, match.text);
    out.push({ file: match.file.replace(/^\.\//, ''), startLine, endLine, startCol, lines });
  }

  out.sort((left, right) => compareText(left.file, right.file) || left.startLine - right.startLine || left.startCol - right.startCol);

  return out;
}

function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

/** The first of the values that is a string, or an empty one. */
function firstString(...values: unknown[]): string {
  return values.find((value): value is string => typeof value === 'string') ?? '';
}

const clipLine = (text: string) => (text.length > MAX_LINE_CHARS ? `${text.slice(0, MAX_LINE_CHARS)}…` : text);

/** Formats sorted AST matches into compact `path:line:text` blocks, capped by match count and total characters. */
export function formatAstMatches(matches: readonly AstMatch[], limit: number, warning?: string): AstSearchResult {
  const blocks: string[] = [];
  let count = 0;
  let chars = 0;
  let truncated = false;

  for (const match of matches) {
    if (count >= limit) {
      truncated = true;
      break;
    }

    const split = match.lines.split(/\r?\n/);
    let block: string;
    if (split.length <= 1) {
      block = `${match.file}:${match.startLine}:${clipLine(split[0] ?? '')}`;
    } else {
      const shown = split.slice(0, MAX_SNIPPET_LINES).map((line, i) => `  ${match.startLine + i}: ${clipLine(line)}`);
      const extra = split.length - MAX_SNIPPET_LINES;
      if (extra > 0) {
        shown.push(`  … (+${extra} more line${extra === 1 ? '' : 's'})`);
      }

      block = `${match.file}:${match.startLine}-${match.endLine}:\n${shown.join('\n')}`;
    }

    const added = block.length + (blocks.length ? 1 : 0);
    if (chars + added > MAX_CHARS) {
      truncated = true;
      break;
    }

    blocks.push(block);
    chars += added;
    count++;
  }

  return { text: blocks.join('\n'), matches: count, truncated, ...(warning ? { warning } : {}) };
}

function extractWarning(stderr: string): string | undefined {
  const line = stderr.split('\n').find((line) => /^Warning:/i.test(line.trim()));

  return line?.trim();
}

export interface OutlineSymbol {
  /** 1-based line number. */
  line: number;
  kind: string;
  /** First signature line, trimmed of body braces. */
  name: string;
}

function signatureOf(text: string): string {
  const first = text.split(/\r?\n/, 1)[0]?.trim() ?? '';

  return first
    .replace(/\s*\{.*$/, '')
    .replace(/:$/, '')
    .trim()
    .slice(0, 120);
}

/** Structural code search with ast-grep: matches AST patterns across 20+ languages, honors .gitignore, skips .git and node_modules. */
export class AstGrepBackend {
  readonly name = 'ast-grep';
  constructor(private bin: string) {}

  async search(root: string, query: AstQuery): Promise<AstSearchResult> {
    const limit = Math.max(1, Math.min(query.limit ?? AST_DEFAULT_LIMIT, AST_MAX_LIMIT));
    const args = ['run', '--pattern', query.pattern, '--json=stream', '--globs', '!.git', '--globs', '!node_modules'];
    if (query.lang) {
      args.push('--lang', query.lang);
    }

    if (query.glob) {
      args.push('--globs', query.glob);
    }

    args.push('--', query.path || '.');
    const { stdout, stderr } = await run(this.bin, args, root);

    return formatAstMatches(parseAstMatches(stdout), limit, extractWarning(stderr));
  }

  /** Fast structural outline of one file (classes, functions, methods, types with 1-based line numbers). Null when the extension is unsupported. */
  async outline(root: string, filePath: string): Promise<OutlineSymbol[] | null> {
    const spec = OUTLINE_BY_EXT[extname(filePath).toLowerCase()];
    if (!spec) {
      return null;
    }

    const rules = spec.kinds.map(([kind, astKind]) => `id: ${kind}\nlanguage: ${spec.lang}\nrule:\n  kind: ${astKind}`).join('\n---\n');
    const { stdout } = await run(this.bin, ['scan', '--inline-rules', rules, '--json=stream', '--', filePath], root);
    const out: OutlineSymbol[] = [];
    for (const raw of stdout.split('\n')) {
      const trimmed = raw.trim();
      if (!trimmed) {
        continue;
      }

      const match = JSON.parse(trimmed) as RawMatch & { ruleId?: unknown };
      const line = typeof match.range?.start?.line === 'number' ? match.range.start.line + 1 : 1;
      const kind = typeof match.ruleId === 'string' ? match.ruleId : 'symbol';
      const text = firstString(match.text, match.lines);
      const name = signatureOf(text);
      if (name) {
        out.push({ line, kind, name });
      }
    }

    out.sort((left, right) => left.line - right.line);

    return out;
  }
}
