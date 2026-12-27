import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { DiagnosticsPlan } from './index';

const TS_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const PLAIN_JS_FILE = /\.[cm]?js$/;
const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/** The nearest tsconfig.json at or above the file's folder, but not above the project root. */
function tsconfigFor(root: string, file: string): string | null {
  let dir = dirname(join(root, file));
  for (;;) {
    const candidate = join(dir, 'tsconfig.json');
    if (existsSync(candidate)) {
      return candidate;
    }

    if (dir === root || !dir.startsWith(root)) {
      return null;
    }

    dir = dirname(dir);
  }
}

/**
 * What to run after a file was edited, or null when there is nothing cheap and sound to run. TypeScript uses the project's
 * own `tsc` (a full check of its tsconfig, then only this file's problems are shown); plain JS without tsconfig uses `node --check`;
 * Python uses `py_compile`; Go uses `gofmt -e`; shell scripts use `sh -n`.
 * Run these in the sandbox, never in the app: the project's tools are the project's code.
 */
export function diagnosticsPlan(root: string, rel: string): DiagnosticsPlan | null {
  const file = rel.replace(/^\/+/, '');
  if (TS_FILE.test(file)) {
    const config = tsconfigFor(root, file);
    if (config && existsSync(join(root, 'node_modules', '.bin', 'tsc'))) {
      return { name: 'tsc', command: `node_modules/.bin/tsc --noEmit --pretty false -p ${quote(relative(root, config) || 'tsconfig.json')}` };
    }

    if (PLAIN_JS_FILE.test(file)) {
      return { name: 'node', command: `node --check ${quote(file)}` };
    }

    return null;
  }

  if (file.endsWith('.py')) {
    return { name: 'python', command: `python3 -m py_compile ${quote(file)}` };
  }

  if (file.endsWith('.go') && existsSync(join(root, 'go.mod'))) {
    return { name: 'go', command: `gofmt -e ${quote(file)} > /dev/null` };
  }

  if (file.endsWith('.sh')) {
    return { name: 'sh', command: `sh -n ${quote(file)}` };
  }

  return null;
}

/** In-process syntax check for JSON files; returns a bracketed note on invalid JSON, else null. */
export function jsonSyntaxCheck(abs: string, file: string): string | null {
  if (!file.toLowerCase().endsWith('.json')) {
    return null;
  }

  try {
    JSON.parse(readFileSync(abs, 'utf8'));

    return null;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);

    return `[json: syntax error in ${file}: ${msg}]`;
  }
}
