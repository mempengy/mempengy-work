import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

/** A command that reports problems in one edited file, and how to read what it prints. */
export interface DiagnosticsPlan {
  name: string;
  command: string;
  /** Lines about `file` in the command's output, and how many lines are about other files. */
  pick: (output: string, file: string) => { lines: string[]; elsewhere: number };
}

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

/** `src/a.ts(3,5): error TS2322: message` plus the indented lines that continue it. */
export function pickTsc(output: string, file: string): { lines: string[]; elsewhere: number } {
  const lines: string[] = [];
  let elsewhere = 0;
  let mine = false;
  for (const line of output.split('\n')) {
    const match = /^(.+?)\((\d+),(\d+)\): (?:error|warning) (TS\d+): (.*)$/.exec(line);
    if (match) {
      mine = match[1].split(sep).join('/').replace(/^\.\//, '') === file.split(sep).join('/');
      if (mine) {
        lines.push(`${match[1]}:${match[2]}:${match[3]} ${match[4]} ${match[5]}`);
      } else {
        elsewhere++;
      }
    } else if (mine && /^\s+\S/.test(line)) {
      lines.push(`  ${line.trim()}`);
    }
  }

  return { lines, elsewhere };
}

/** `File "a.py", line 3` then the code, a caret and `SyntaxError: ...`, as py_compile prints it. */
export function pickPython(output: string, file: string): { lines: string[]; elsewhere: number } {
  const at = /File "([^"]+)", line (\d+)/.exec(output);
  const msg = /^(\w*Error): (.*)$/m.exec(output);
  if (!at || !msg) {
    return { lines: [], elsewhere: 0 };
  }

  return { lines: [`${file}:${at[2]} ${msg[1]}: ${msg[2]}`], elsewhere: 0 };
}

/** `node --check` prints `<path>:<line>` and `SyntaxError: ...`. */
export function pickNode(output: string, file: string): { lines: string[]; elsewhere: number } {
  const clean = output.replace(/^\[stderr\]\s*/gm, '');
  const msg = /^(SyntaxError): (.*)$/m.exec(clean);
  if (!msg) {
    return { lines: [], elsewhere: 0 };
  }

  const at = /:(\d+)\s*$/m.exec(clean.slice(0, msg.index));

  return { lines: [`${file}${at ? `:${at[1]}` : ''} ${msg[1]}: ${msg[2]}`], elsewhere: 0 };
}

/** `sh -n` prints `<file>: line <n>: syntax error ...`. */
export function pickShell(output: string, file: string): { lines: string[]; elsewhere: number } {
  const clean = output.replace(/^\[stderr\]\s*/gm, '');
  const lines = clean
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /syntax error|unexpected/i.test(line))
    .slice(0, 5)
    .map((line) => (line.includes(file) ? line : `${file}: ${line}`));

  return { lines, elsewhere: 0 };
}

/** `gofmt -e` prints `<file>:<line>:<col>: <message>`. */
export function pickGo(output: string, file: string): { lines: string[]; elsewhere: number } {
  const clean = output.replace(/^\[stderr\]\s*/gm, '');
  const lines = clean
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^.+?:\d+:\d+:\s+/.test(line))
    .slice(0, 10)
    .map((line) => (line.startsWith(file) ? line : line.replace(/^[^:]+:/, `${file}:`)));

  return { lines, elsewhere: 0 };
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
      return { name: 'tsc', command: `node_modules/.bin/tsc --noEmit --pretty false -p ${quote(relative(root, config) || 'tsconfig.json')}`, pick: pickTsc };
    }

    if (PLAIN_JS_FILE.test(file)) {
      return { name: 'node', command: `node --check ${quote(file)}`, pick: pickNode };
    }

    return null;
  }

  if (file.endsWith('.py')) {
    return { name: 'python', command: `python3 -m py_compile ${quote(file)}`, pick: pickPython };
  }

  if (file.endsWith('.go') && existsSync(join(root, 'go.mod'))) {
    return { name: 'go', command: `gofmt -e ${quote(file)} > /dev/null`, pick: pickGo };
  }

  if (file.endsWith('.sh')) {
    return { name: 'sh', command: `sh -n ${quote(file)}`, pick: pickShell };
  }

  return null;
}

/** The note added to an edit's result: this file's problems, or nothing when it is clean. */
export function describeDiagnostics(plan: DiagnosticsPlan, output: string, file: string): string | null {
  const { lines, elsewhere } = plan.pick(output, file);
  const tail = elsewhere ? `\n(${elsewhere} more problem${elsewhere === 1 ? '' : 's'} in other files; run_checks shows them.)` : '';
  if (!lines.length) {
    return elsewhere ? `[${plan.name}: no problems in ${file}.${tail}]` : null;
  }

  const shown = lines.slice(0, 15);
  const count = lines.filter((line) => !line.startsWith(' ')).length;

  return `[${plan.name}: ${count} problem${count === 1 ? '' : 's'} in ${file}\n${shown.join('\n')}${lines.length > shown.length ? '\n…' : ''}${tail}]`;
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
