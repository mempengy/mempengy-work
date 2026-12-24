/** Running `git` for the app's own reads and for the git tools: fixed arguments, never a shell, and the repository's own configuration kept from running programs. */
import { execFile } from 'node:child_process';
import { scrubbedEnv } from './sandbox';

const TIMEOUT_MS = 20_000;
const MAX_CHARS = 30_000;

/**
 * Settings that stop a repository's own configuration from running programs while we only read it: no file-system monitor,
 * no external diff or text conversion, no pager, no optional index locks that would write to the repository.
 */
export const SAFE = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.pager=cat',
  '-c',
  'diff.external=',
  '-c',
  'core.hooksPath=/dev/null',
  '--no-pager',
  '--no-optional-locks'
];

/** Runs `git` with fixed arguments, never through a shell. Resolves to the output, or an `Error: ...` string the model can act on. */
export function runGit(cwd: string, args: string[], git = 'git'): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      git,
      [...SAFE, ...args],
      { cwd, timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', env: { ...scrubbedEnv(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } },
      (failure, stdout, stderr) => {
        if (failure) {
          const message = (stderr || failure.message).trim();
          if (/not a git repository/i.test(message)) {
            return resolve('Error: This folder is not a git repository.');
          }

          if ((failure as NodeJS.ErrnoException).code === 'ENOENT') {
            return resolve('Error: git is not installed or not on the PATH.');
          }

          return resolve(`Error: ${message.split('\n').slice(0, 5).join('\n')}`);
        }

        resolve(
          stdout.length > MAX_CHARS
            ? `${stdout.slice(0, MAX_CHARS)}\n\n[Output truncated at ${MAX_CHARS} characters: narrow it with a path or a smaller range]`
            : stdout
        );
      }
    );
  });
}

/** Like `runGit`, but throws on failure and does not cut the output: for the app's own reads, not for the model. */
export function gitRaw(cwd: string, args: string[], git = 'git'): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      git,
      [...SAFE, ...args],
      { cwd, timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', env: { ...scrubbedEnv(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } },
      (failure, stdout, stderr) => (failure ? reject(new Error((stderr || failure.message).trim())) : resolve(stdout))
    );
  });
}
