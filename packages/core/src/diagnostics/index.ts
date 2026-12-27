import { sep } from 'node:path';

/** A command that reports problems in one edited file, and how to read what it prints. */
export type DiagnosticsKind = 'tsc' | 'node' | 'python' | 'go' | 'sh';

/** What to run for an edited file. Plain data, so it can come from another machine; `pickerFor` says how to read what it prints. */
export interface DiagnosticsPlan {
  name: DiagnosticsKind;
  command: string;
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

const PICKERS: Record<DiagnosticsKind, (output: string, file: string) => { lines: string[]; elsewhere: number }> = {
  tsc: pickTsc,
  node: pickNode,
  python: pickPython,
  go: pickGo,
  sh: pickShell
};

/** How to read what a plan's command prints. */
export const pickerFor = (name: DiagnosticsKind) => PICKERS[name];

/** The note added to an edit's result: this file's problems, or nothing when it is clean. */
export function describeDiagnostics(plan: DiagnosticsPlan, output: string, file: string): string | null {
  const { lines, elsewhere } = pickerFor(plan.name)(output, file);
  const tail = elsewhere ? `\n(${elsewhere} more problem${elsewhere === 1 ? '' : 's'} in other files; run_checks shows them.)` : '';
  if (!lines.length) {
    return elsewhere ? `[${plan.name}: no problems in ${file}.${tail}]` : null;
  }

  const shown = lines.slice(0, 15);
  const count = lines.filter((line) => !line.startsWith(' ')).length;

  return `[${plan.name}: ${count} problem${count === 1 ? '' : 's'} in ${file}\n${shown.join('\n')}${lines.length > shown.length ? '\n…' : ''}${tail}]`;
}
