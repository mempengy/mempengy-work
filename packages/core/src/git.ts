/** Running `git` for the app's own reads and for the git tools: fixed arguments, never a shell, and the repository's own configuration kept from running programs. */
import { execFile } from 'node:child_process';
import { GIT_ADDRESS, scrubbedEnv } from './sandbox';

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
  `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
  '--no-pager',
  '--no-optional-locks'
];

export interface GitExecOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  acceptExitCodes?: readonly number[];
  git?: string;
}

export interface GitExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs `git` with fixed arguments, never through a shell, returning the exit code alongside output. */
export function gitExec(cwd: string, args: string[], options: GitExecOptions = {}): Promise<GitExecResult> {
  const { timeoutMs = TIMEOUT_MS, signal, env, acceptExitCodes = [0], git = 'git' } = options;

  return new Promise((resolve, reject) => {
    execFile(
      git,
      [...SAFE, ...args],
      {
        cwd,
        timeout: timeoutMs,
        signal,
        maxBuffer: 64 * 1024 * 1024,
        encoding: 'utf8',
        env: { ...scrubbedEnv(), ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GCM_INTERACTIVE: 'never' }
      },
      (failure, stdout, stderr) => {
        if (!failure) {
          return resolve({ code: 0, stdout, stderr });
        }

        const exitCode = typeof (failure as NodeJS.ErrnoException).code === 'number' ? Number((failure as NodeJS.ErrnoException).code) : -1;
        if (acceptExitCodes.includes(exitCode)) {
          return resolve({ code: exitCode, stdout, stderr });
        }

        const message = (stderr || failure.message).trim();
        const err = new Error(message);
        if ((failure as NodeJS.ErrnoException).code) {
          (err as NodeJS.ErrnoException).code = (failure as NodeJS.ErrnoException).code;
        }

        reject(err);
      }
    );
  });
}

/**
 * The arguments that print a remote's address. In a container `get-url` would show the control plane's git address, so the address is
 * read as the repository has it.
 */
export function remoteUrlArgs(name: string): string[] {
  return process.env[GIT_ADDRESS] ? ['config', '--get', `remote.${name}.url`] : ['remote', 'get-url', name];
}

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
