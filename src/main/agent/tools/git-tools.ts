import { execFile } from 'node:child_process';
import { tool } from 'langchain';
import { z } from 'zod';
import { scrubbedEnv } from '../../sandbox';
import { inWorkspace, relativeTo } from '../workspace-path';
import { assertWritable, foldersOf, rootFor } from '../roots';
import type { ToolConfig } from './tool-helpers';

const TIMEOUT_MS = 20_000;
const MAX_CHARS = 30_000;

/** Lockfiles skipped from whole-repo `git_diff` by default so dependency churn does not flood context; still visible when named in `path`. */
const LOCKFILE_EXCLUDES = [
  ':!package-lock.json',
  ':!**/package-lock.json',
  ':!yarn.lock',
  ':!**/yarn.lock',
  ':!pnpm-lock.yaml',
  ':!**/pnpm-lock.yaml',
  ':!Cargo.lock',
  ':!**/Cargo.lock',
  ':!poetry.lock',
  ':!**/poetry.lock',
  ':!uv.lock',
  ':!**/uv.lock',
  ':!Gemfile.lock',
  ':!**/Gemfile.lock',
  ':!composer.lock',
  ':!**/composer.lock'
];

/**
 * Settings that stop a repository's own configuration from running programs while we only read it: no file-system monitor,
 * no external diff or text conversion, no pager, no optional index locks that would write to the repository.
 */
const SAFE = [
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
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr || err.message).trim();
          if (/not a git repository/i.test(msg)) {
            return resolve('Error: This folder is not a git repository.');
          }

          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            return resolve('Error: git is not installed or not on the PATH.');
          }

          return resolve(`Error: ${msg.split('\n').slice(0, 5).join('\n')}`);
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
      (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim())) : resolve(stdout))
    );
  });
}

/** A revision, branch, tag or range typed by the model. It may not look like an option, so it can never add a flag to the command. */
const rev = z
  .string()
  .min(1)
  .max(200)
  .refine((revision) => !revision.startsWith('-') && !/[\s\0]/.test(revision), 'Not a valid revision.');

/** The arguments that say which repository a call is about. */
type Target = { folder?: string; path?: string; paths?: string[] };

/** The repository a call is about: `folder` if given, else the added folder its path points into, else the main folder. */
function repoOf(cfg: ToolConfig, input: Target): string {
  const main = cfg?.configurable?.workspace;
  if (!main) {
    throw new Error('This chat has no working folder.');
  }

  const folders = foldersOf(cfg);
  if (input?.folder) {
    const at = rootFor(main, folders, input.folder);
    if (at.added) {
      return at.root;
    }

    if (input.folder !== main) {
      throw new Error(`${input.folder} is not one of the project's folders.`);
    }

    return main;
  }

  return rootFor(main, folders, input?.path ?? input?.paths?.[0]).root;
}

/** A path as the repository knows it: an added folder's absolute path becomes relative to it. */
const inRepo = (cwd: string, path: string): string =>
  relativeTo(cwd, inWorkspace(cwd, path === cwd || path.startsWith(`${cwd}/`) ? path.slice(cwd.length) || '.' : path));

const folder = z.string().optional().describe('An added folder of the project, as its absolute path. Omit for the main folder.');

const pathArg = (workspace: string, path?: string) => (path ? inRepo(workspace, path) : undefined);

/** Runs a reading git tool in the call's repository, and reports a failure as its result. */
const guard =
  <TInput extends object>(fn: (input: TInput, workspace: string) => Promise<string>) =>
  async (input: TInput, cfg: ToolConfig): Promise<string> => {
    try {
      return (await fn(input, repoOf(cfg, input as Target))) || '(no output)';
    } catch (e) {
      return `Error: ${e instanceof Error ? e.message : String(e)}`;
    }
  };

type GitGuard = typeof guard;

function statusTool(git: string, guard: GitGuard) {
  return tool(
    guard((_i, cwd) =>
      runGit(cwd, ['status', '--porcelain=v1', '--branch', '--untracked-files=normal'], git).then((output) =>
        output.startsWith('Error') ? output : `${output}\n(Lines: XY path. X is staged, Y is unstaged, ?? is untracked.)`
      )
    ),
    {
      name: 'git_status',
      description: 'Show the current branch and which files are changed, staged or untracked in the project repository.',
      schema: z.object({ folder })
    }
  );
}

function diffTool(git: string, guard: GitGuard) {
  return tool(
    guard(async (i: { staged?: boolean; base?: string; path?: string; stat?: boolean }, cwd) => {
      const args = ['diff', '--no-ext-diff', '--no-textconv', '--no-color'];
      if (i.stat) {
        args.push('--stat');
      }

      if (i.staged) {
        args.push('--cached');
      }

      if (i.base) {
        args.push(rev.parse(i.base));
      }

      const path = pathArg(cwd, i.path);
      const unfiltered = i.stat ? args : [...args, '--', '.', ...LOCKFILE_EXCLUDES];
      const fullArgs = path ? [...args, '--', path] : unfiltered;
      const out = await runGit(cwd, fullArgs, git);
      if (!i.stat && out.includes('[Output truncated at ')) {
        const statArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--stat'];
        if (i.staged) {
          statArgs.push('--cached');
        }

        if (i.base) {
          statArgs.push(rev.parse(i.base));
        }

        const stat = await runGit(cwd, path ? [...statArgs, '--', path] : statArgs, git);
        if (stat && !stat.startsWith('Error:')) {
          return `[Diff summary (full diff truncated below):]\n${stat.trimEnd()}\n\n${out}`;
        }
      }

      return out;
    }),
    {
      name: 'git_diff',
      description:
        'Show changes in the repository. By default the unstaged changes in the working tree; staged: true shows what is staged; base compares the working tree to a revision (e.g. "main" or "HEAD~3"); base "A..B" compares two revisions. Use stat: true for a summary and path to limit to one file or folder.',
      schema: z.object({ folder, staged: z.boolean().optional(), base: z.string().optional(), path: z.string().optional(), stat: z.boolean().optional() })
    }
  );
}

function logTool(git: string, guard: GitGuard) {
  return tool(
    guard((i: { limit?: number; path?: string; author?: string; grep?: string; rev?: string }, cwd) => {
      const args = ['log', '--no-color', '--decorate=short', '--date=short', '--format=%h %ad %an  %s%d', `-n${Math.min(i.limit ?? 20, 100)}`];
      if (i.author) {
        args.push(`--author=${i.author}`);
      }

      if (i.grep) {
        args.push(`--grep=${i.grep}`, '--regexp-ignore-case');
      }

      if (i.rev) {
        args.push(rev.parse(i.rev));
      }

      const path = pathArg(cwd, i.path);

      return runGit(cwd, path ? [...args, '--', path] : args, git);
    }),
    {
      name: 'git_log',
      description:
        'Show recent commits, one per line (hash, date, author, subject). Filter by path, author or a message search; rev picks the branch or range to start from.',
      schema: z.object({
        folder,
        limit: z.number().int().min(1).max(100).optional(),
        path: z.string().optional(),
        author: z.string().optional(),
        grep: z.string().optional(),
        rev: z.string().optional()
      })
    }
  );
}

function showTool(git: string, guard: GitGuard) {
  return tool(
    guard((i: { rev: string; path?: string; stat?: boolean }, cwd) => {
      const args = ['show', '--no-ext-diff', '--no-textconv', '--no-color', i.stat ? '--stat' : '--patch', rev.parse(i.rev)];
      const path = pathArg(cwd, i.path);

      return runGit(cwd, path ? [...args, '--', path] : args, git);
    }),
    {
      name: 'git_show',
      description: 'Show one commit: its message and its changes. Use stat: true for just the list of files, and path to see the change to one file.',
      schema: z.object({ folder, rev: z.string(), path: z.string().optional(), stat: z.boolean().optional() })
    }
  );
}

function blameTool(git: string, guard: GitGuard) {
  return tool(
    guard((i: { path: string; start?: number; end?: number; rev?: string }, cwd) => {
      const args = ['blame', '--date=short'];
      if (i.start) {
        args.push('-L', `${i.start},${i.end ?? i.start + 40}`);
      }

      if (i.rev) {
        args.push(rev.parse(i.rev));
      }

      return runGit(cwd, [...args, '--', pathArg(cwd, i.path)!], git);
    }),
    {
      name: 'git_blame',
      description: 'Show who last changed each line of a file, and in which commit. Give start (and end) to blame only a range of lines.',
      schema: z.object({
        folder,
        path: z.string(),
        start: z.number().int().min(1).optional(),
        end: z.number().int().min(1).optional(),
        rev: z.string().optional()
      })
    }
  );
}

/** Read-only git for code chats: status, diff, history and blame. Nothing here changes the repository. */
export function gitTools(git = 'git') {
  return [statusTool(git, guard), diffTool(git, guard), logTool(git, guard), showTool(git, guard), blameTool(git, guard)];
}

/** The same for a tool that changes the repository: never in a folder the chat may only read. */
const writeGuard =
  <TInput extends object>(fn: (input: TInput, workspace: string) => Promise<string>) =>
  async (input: TInput, cfg: ToolConfig): Promise<string> => {
    try {
      const cwd = repoOf(cfg, input as Target);
      assertWritable(cfg, cwd !== cfg.configurable?.workspace);

      return (await fn(input, cwd)) || '(done)';
    } catch (e) {
      return `Error: ${e instanceof Error ? e.message : String(e)}`;
    }
  };

/** A branch name the model chose: plain characters only, never something that reads as an option, and no `..` or trailing dot or slash. */
const branchName = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, 'Use letters, digits, ".", "_", "-" and "/" only.')
  .refine(
    (branch) => !branch.includes('..') && !branch.endsWith('/') && !branch.endsWith('.') && !branch.endsWith('.lock') && !branch.includes('//'),
    'Not a valid branch name.'
  );

/**
 * Git tools that change the repository, kept small on purpose: stage files, commit what is staged, and switch or create a branch.
 * There is no push, reset, rebase, stash, force or branch deletion, so nothing here can lose work or reach the network.
 * Repository hooks stay off (see SAFE), so a hook cannot run code through these. They wait for approval in every mode but auto.
 */
export function gitWriteTools(git = 'git') {
  return [
    tool(
      writeGuard(async (i: { paths: string[] }, cwd) => {
        const paths = i.paths.map((path) => inRepo(cwd, path));
        const out = await runGit(cwd, ['add', '--', ...paths], git);

        return out.startsWith('Error') ? out : `Staged: ${paths.join(', ')}\n${await runGit(cwd, ['status', '--porcelain=v1', '--branch'], git)}`;
      }),
      {
        name: 'git_add',
        description:
          'Stage files for the next commit. Give the paths of the files or folders to stage (use "." for everything under the project). Stage only what belongs in the commit; check git_status and git_diff first.',
        schema: z.object({ folder, paths: z.array(z.string().min(1)).min(1).max(100) })
      }
    ),
    tool(
      writeGuard(async (i: { message: string; all?: boolean }, cwd) => {
        const staged = await runGit(cwd, ['diff', '--cached', '--name-only'], git);
        if (staged.startsWith('Error')) {
          return staged;
        }

        if (!i.all && !staged.trim()) {
          return 'Error: Nothing is staged. Stage files with git_add first, or pass all: true to commit every change to tracked files.';
        }

        return runGit(cwd, ['commit', ...(i.all ? ['--all'] : []), '--no-verify', '-m', i.message], git);
      }),
      {
        name: 'git_commit',
        description:
          'Commit the staged changes with a message (all: true also includes changes to files git already tracks, but never new files). Write a short subject line, then a blank line and a body if the change needs explaining. Repository hooks do not run. Only commit when the user asked you to.',
        schema: z.object({ folder, message: z.string().min(1).max(5000), all: z.boolean().optional() })
      }
    ),
    tool(
      writeGuard((i: { branch: string; create?: boolean; from?: string }, cwd) => {
        const name = branchName.parse(i.branch);
        const args = ['switch', '--no-guess'];
        if (i.create) {
          args.push('-c', name, ...(i.from ? [rev.parse(i.from)] : []));
        } else {
          args.push(name);
        }

        return runGit(cwd, args, git).then((output) => (output.startsWith('Error') ? output : output.trim() || `Now on ${name}.`));
      }),
      {
        name: 'git_switch',
        description:
          'Switch to an existing branch, or create a new one with create: true (from picks the starting point, default the current commit). Git refuses the switch if uncommitted changes would be overwritten; do not work around that, tell the user.',
        schema: z.object({ folder, branch: z.string(), create: z.boolean().optional(), from: z.string().optional() })
      }
    )
  ];
}
