import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join, sep } from 'node:path';
import { MAX_CHARS } from './ripgrep';
import type { AstQuery, AstSearchResult } from './types';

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
      const hit = [unpacked, found].find((p) => existsSync(p));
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

  return candidates.find((p): p is string => !!p && existsSync(p)) ?? packagedAstGrep();
}

const run = (bin: string, args: string[], cwd: string) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    execFile(bin, args, { cwd, timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: 'utf8' }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? (err as unknown as { code: number }).code : -1) : 0;
      // Exit 1 means "no matches"; anything else with no stdout is a real failure (bad lang, missing binary, timeout).
      if (err && code !== 1 && !stdout) {
        const msg =
          stderr?.split('\n').find((l) => l.trim()) ?? err.message.split('\n').find((l) => l.trim() && !l.startsWith('Command failed')) ?? err.message;

        return reject(new Error(msg.replace(/^error:\s*/i, '')));
      }

      resolve({ code, stdout, stderr });
    });
  });

/** Whether an ast-grep that runs exists at `bin`. Checks `--version` so Linux's `sg` (set-group) is never mistaken for ast-grep. */
export async function astGrepWorks(bin: string): Promise<boolean> {
  try {
    return (await run(bin, ['--version'], process.cwd())).stdout.startsWith('ast-grep');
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

    const m = JSON.parse(trimmed) as RawMatch;
    if (typeof m.file !== 'string') {
      continue;
    }

    const startLine = typeof m.range?.start?.line === 'number' ? m.range.start.line + 1 : 1;
    const endLine = typeof m.range?.end?.line === 'number' ? m.range.end.line + 1 : startLine;
    const startCol = typeof m.range?.start?.column === 'number' ? m.range.start.column : 0;
    const lines = typeof m.lines === 'string' ? m.lines : typeof m.text === 'string' ? m.text : '';
    out.push({ file: m.file.replace(/^\.\//, ''), startLine, endLine, startCol, lines });
  }

  out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.startLine - b.startLine || a.startCol - b.startCol));

  return out;
}

const clipLine = (s: string) => (s.length > MAX_LINE_CHARS ? `${s.slice(0, MAX_LINE_CHARS)}…` : s);

/** Formats sorted AST matches into compact `path:line:text` blocks, capped by match count and total characters. */
export function formatAstMatches(matches: readonly AstMatch[], limit: number, warning?: string): AstSearchResult {
  const blocks: string[] = [];
  let count = 0;
  let chars = 0;
  let truncated = false;

  for (const m of matches) {
    if (count >= limit) {
      truncated = true;
      break;
    }

    const split = m.lines.split(/\r?\n/);
    let block: string;
    if (split.length <= 1) {
      block = `${m.file}:${m.startLine}:${clipLine(split[0] ?? '')}`;
    } else {
      const shown = split.slice(0, MAX_SNIPPET_LINES).map((line, i) => `  ${m.startLine + i}: ${clipLine(line)}`);
      const extra = split.length - MAX_SNIPPET_LINES;
      if (extra > 0) {
        shown.push(`  … (+${extra} more line${extra === 1 ? '' : 's'})`);
      }

      block = `${m.file}:${m.startLine}-${m.endLine}:\n${shown.join('\n')}`;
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
  const line = stderr.split('\n').find((l) => /^Warning:/i.test(l.trim()));

  return line?.trim();
}

export interface OutlineSymbol {
  /** 1-based line number. */
  line: number;
  kind: string;
  /** First signature line, trimmed of body braces. */
  name: string;
}

interface OutlineSpec {
  lang: string;
  kinds: readonly [kind: string, astKind: string][];
}

const TS_KINDS: readonly [string, string][] = [
  ['function', 'function_declaration'],
  ['class', 'class_declaration'],
  ['interface', 'interface_declaration'],
  ['type', 'type_alias_declaration'],
  ['enum', 'enum_declaration'],
  ['method', 'method_definition']
];
const JS_KINDS: readonly [string, string][] = [
  ['function', 'function_declaration'],
  ['class', 'class_declaration'],
  ['method', 'method_definition']
];
const JAVA_KINDS: readonly [string, string][] = [
  ['class', 'class_declaration'],
  ['interface', 'interface_declaration'],
  ['enum', 'enum_declaration'],
  ['record', 'record_declaration'],
  ['method', 'method_declaration'],
  ['constructor', 'constructor_declaration']
];
const C_KINDS: readonly [string, string][] = [
  ['function', 'function_definition'],
  ['struct', 'struct_specifier'],
  ['enum', 'enum_specifier']
];
const CPP_KINDS: readonly [string, string][] = [
  ['function', 'function_definition'],
  ['class', 'class_specifier'],
  ['struct', 'struct_specifier'],
  ['enum', 'enum_specifier']
];

const OUTLINE_BY_EXT: Record<string, OutlineSpec> = {
  '.ts': { lang: 'TypeScript', kinds: TS_KINDS },
  '.mts': { lang: 'TypeScript', kinds: TS_KINDS },
  '.cts': { lang: 'TypeScript', kinds: TS_KINDS },
  '.tsx': { lang: 'Tsx', kinds: TS_KINDS },
  '.js': { lang: 'JavaScript', kinds: JS_KINDS },
  '.mjs': { lang: 'JavaScript', kinds: JS_KINDS },
  '.cjs': { lang: 'JavaScript', kinds: JS_KINDS },
  '.jsx': { lang: 'JavaScript', kinds: JS_KINDS },
  '.py': {
    lang: 'Python',
    kinds: [
      ['class', 'class_definition'],
      ['function', 'function_definition']
    ]
  },
  '.java': { lang: 'Java', kinds: JAVA_KINDS },
  '.kt': {
    lang: 'Kotlin',
    kinds: [
      ['class', 'class_declaration'],
      ['object', 'object_declaration'],
      ['function', 'function_declaration']
    ]
  },
  '.kts': {
    lang: 'Kotlin',
    kinds: [
      ['class', 'class_declaration'],
      ['object', 'object_declaration'],
      ['function', 'function_declaration']
    ]
  },
  '.go': {
    lang: 'Go',
    kinds: [
      ['function', 'function_declaration'],
      ['method', 'method_declaration'],
      ['type', 'type_spec']
    ]
  },
  '.rs': {
    lang: 'Rust',
    kinds: [
      ['function', 'function_item'],
      ['struct', 'struct_item'],
      ['enum', 'enum_item'],
      ['trait', 'trait_item'],
      ['impl', 'impl_item']
    ]
  },
  '.c': { lang: 'C', kinds: C_KINDS },
  '.h': { lang: 'C', kinds: C_KINDS },
  '.cpp': { lang: 'Cpp', kinds: CPP_KINDS },
  '.cc': { lang: 'Cpp', kinds: CPP_KINDS },
  '.cxx': { lang: 'Cpp', kinds: CPP_KINDS },
  '.hpp': { lang: 'Cpp', kinds: CPP_KINDS },
  '.cs': {
    lang: 'CSharp',
    kinds: [
      ['class', 'class_declaration'],
      ['interface', 'interface_declaration'],
      ['struct', 'struct_declaration'],
      ['enum', 'enum_declaration'],
      ['method', 'method_declaration']
    ]
  },
  '.rb': {
    lang: 'Ruby',
    kinds: [
      ['class', 'class'],
      ['module', 'module'],
      ['method', 'method']
    ]
  },
  '.swift': {
    lang: 'Swift',
    kinds: [
      ['class', 'class_declaration'],
      ['protocol', 'protocol_declaration'],
      ['function', 'function_declaration']
    ]
  },
  '.php': {
    lang: 'Php',
    kinds: [
      ['class', 'class_declaration'],
      ['interface', 'interface_declaration'],
      ['trait', 'trait_declaration'],
      ['function', 'function_definition'],
      ['method', 'method_declaration']
    ]
  }
};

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

  async search(root: string, q: AstQuery): Promise<AstSearchResult> {
    const limit = Math.max(1, Math.min(q.limit ?? AST_DEFAULT_LIMIT, AST_MAX_LIMIT));
    const args = ['run', '--pattern', q.pattern, '--json=stream', '--globs', '!.git', '--globs', '!node_modules'];
    if (q.lang) {
      args.push('--lang', q.lang);
    }

    if (q.glob) {
      args.push('--globs', q.glob);
    }

    args.push('--', q.path || '.');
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

      const m = JSON.parse(trimmed) as RawMatch & { ruleId?: unknown };
      const line = typeof m.range?.start?.line === 'number' ? m.range.start.line + 1 : 1;
      const kind = typeof m.ruleId === 'string' ? m.ruleId : 'symbol';
      const text = typeof m.text === 'string' ? m.text : typeof m.lines === 'string' ? m.lines : '';
      const name = signatureOf(text);
      if (name) {
        out.push({ line, kind, name });
      }
    }

    out.sort((a, b) => a.line - b.line);

    return out;
  }
}
