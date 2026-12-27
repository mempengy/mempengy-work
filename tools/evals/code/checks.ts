/** What every task is made of and judged with. */
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface EvalTask {
  id: string;
  /** What it checks, in a line, for the report. */
  about: string;
  files: Record<string, string>;
  prompt: string;
  /** Whether the runner initializes a local Git repository for this fixture. Defaults to true. */
  initializeGit?: boolean;
  /** Files owned by the user and already dirty before the agent starts. */
  userOwnedFiles?: Record<string, string>;
  /** Judges the folder after the run. `answer` is the model's final text. */
  verify: (dir: string, answer: string) => Promise<Verdict> | Verdict;
  /** Smaller than the model's real window, to make clearing and summarizing happen on a short task. */
  contextLimit?: number;
  /** A correct solution, as the files it changes. The tests lay it over the start to prove the task can be passed. */
  solution: Record<string, string>;
}
export interface Verdict {
  pass: boolean;
  detail: string;
}

/** Runs the project's own tests the way a person would: `node --test`. */
export function nodeTests(dir: string): Promise<Verdict> {
  // Inside `node --test` this variable makes a nested run report success without running anything.
  const { NODE_TEST_CONTEXT: _skip, ...env } = process.env;

  return new Promise((resolve) =>
    execFile('node', ['--test', '--test-reporter=spec'], { cwd: dir, env, timeout: 60_000 }, (err, stdout, stderr) =>
      resolve({ pass: !err, detail: err ? describeFailure(String(stdout) + String(stderr)) : 'tests pass' })
    )
  );
}

/** Runs the project's tests plus checks the agent never saw, so a fix shaped to the visible test is not enough. */
export function withHiddenTests(dir: string, body: string): Promise<Verdict> {
  writeFileSync(join(dir, 'test', 'zz-hidden.test.js'), `const test = require('node:test')\nconst assert = require('node:assert/strict')\n${body}`);

  return nodeTests(dir);
}

export const tail = (output: string) => output.trim().split('\n').slice(-8).join('\n');

/** The names of the failed tests first, since reports cut a long detail short, then the end of the output for the last one's error. */
function describeFailure(output: string): string {
  const names = [...output.matchAll(/^\s*✖ (.+?) \([\d.]+ms\)$/gm)].map((match) => match[1]);
  const failed = names.length ? `failed: ${[...new Set(names)].join(', ')}\n` : '';

  return failed + tail(output);
}

export const read = (dir: string, file: string) => readFileSync(join(dir, file), 'utf8');
/** Checks that a no-edit task left the complete fixture unchanged, including untracked files. */
export function unchangedFiles(dir: string, initial: Record<string, string>): Verdict {
  const actual = new Map<string, string>();
  const walk = (folder: string, prefix = '') => {
    for (const name of readdirSync(folder)) {
      if (!prefix && name === '.git') {
        continue;
      }

      const relative = prefix ? `${prefix}/${name}` : name;
      const path = join(folder, name);
      if (statSync(path).isDirectory()) {
        walk(path, relative);
      } else {
        actual.set(relative, readFileSync(path, 'utf8'));
      }
    }
  };

  walk(dir);
  const added = [...actual.keys()].filter((file) => !(file in initial));
  const missing = Object.keys(initial).filter((file) => !actual.has(file));
  const changed = Object.keys(initial).filter((file) => actual.has(file) && actual.get(file) !== initial[file]);

  return check(
    !added.length && !missing.length && !changed.length,
    `fixture changed (added: ${added.join(', ') || 'none'}; missing: ${missing.join(', ') || 'none'}; modified: ${changed.join(', ') || 'none'})`
  );
}
export const all = (...vs: Verdict[]): Verdict => ({ pass: vs.every((verdict) => verdict.pass), detail: vs.map((verdict) => verdict.detail).join('; ') });
export const check = (pass: boolean, detail: string): Verdict => ({ pass, detail: pass ? 'ok' : detail });

export const pkg = '{"name":"fixture","version":"1.0.0","type":"commonjs"}\n';
