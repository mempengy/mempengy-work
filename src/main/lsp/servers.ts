import { existsSync, readdirSync } from 'node:fs';
import { delimiter, dirname, extname, join } from 'node:path';

export type LangId = 'ts' | 'py';

const TS_EXT = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);

export function langOf(path: string): LangId | null {
  const e = extname(path).toLowerCase();

  return TS_EXT.has(e) ? 'ts' : e === '.py' ? 'py' : null;
}

export const languageIdOf = (path: string): string => {
  const e = extname(path).toLowerCase();

  return e === '.tsx'
    ? 'typescriptreact'
    : e === '.jsx'
      ? 'javascriptreact'
      : e === '.py'
        ? 'python'
        : e === '.js' || e === '.mjs' || e === '.cjs'
          ? 'javascript'
          : 'typescript';
};

const onPath = (bin: string): string | null => {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const p = join(dir, bin);
    if (dir && existsSync(p)) {
      return p;
    }
  }

  return null;
};

/** TypeScript 7's native compiler is its own language server (`tsc --lsp --stdio`). Older TypeScript has none, so such projects use the one that ships with the app. */
function nativeTsc(root: string): string | null {
  const exe = `node_modules/@typescript/typescript-${process.platform}-${process.arch}/lib/tsc${process.platform === 'win32' ? '.exe' : ''}`;
  // The package does not export its binary for require.resolve, so look for it the way node does: in each parent folder's node_modules.
  for (const start of [root, process.cwd()]) {
    for (let dir = start; ; dir = dirname(dir)) {
      for (const base of [dir.replace('app.asar', 'app.asar.unpacked'), dir]) {
        const p = join(base, exe);
        if (existsSync(p)) {
          return p;
        }
      }

      if (dirname(dir) === dir) {
        break;
      }
    }
  }

  return null;
}

const quote = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`;

/** The command that starts a language server for this language in this project, or null when none is installed. */
export function serverCommand(lang: LangId, root: string): string | null {
  if (lang === 'ts') {
    const tsc = nativeTsc(root);

    return tsc ? `${quote(tsc)} --lsp --stdio` : null;
  }

  const pyright = onPath('pyright-langserver');
  if (pyright) {
    return `${quote(pyright)} --stdio`;
  }

  const pylsp = onPath('pylsp');

  return pylsp ? quote(pylsp) : null;
}

/** Languages this project seems to use, from its marker files; TypeScript first. */
export function languagesIn(root: string): LangId[] {
  let names: string[] = [];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }

  const out: LangId[] = [];
  if (names.some((n) => /^(tsconfig.*\.json|jsconfig\.json|package\.json)$/.test(n))) {
    out.push('ts');
  }

  if (names.some((n) => /^(pyproject\.toml|setup\.py|setup\.cfg|requirements.*\.txt|Pipfile)$/.test(n)) || names.some((n) => n.endsWith('.py'))) {
    out.push('py');
  }

  return out;
}
