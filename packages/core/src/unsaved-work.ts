// Work that exists only on a computer that goes away. A computer the server started keeps its files on scratch space, so a repository with
// changes that were not committed, or commits that were not pushed, is lost when the computer stops. This finds such work, says it in
// words for the model, and names the branch a chat saves its work to.
import { execFile } from 'node:child_process';
import { posix } from 'node:path';
import { scrubbedEnv } from './sandbox';

/** A repository on the computer that holds work nowhere else has. */
export interface UnsavedRepository {
  folder: string;
  /** The branch checked out, or `(detached)`. */
  branch: string;
  /** Files changed or new, not committed. Ignored files are not counted. */
  dirtyFiles: number;
  /** Commits that no remote has. */
  unpushedCommits: number;
  /** Whether the repository has a remote to push to. */
  hasRemote: boolean;
}

/** What a run asks of a computer: the repositories under these folders, and the branch this chat saves to. */
export interface UnsavedWorkChecker {
  branch: string;
  find(folders: string[]): Promise<UnsavedRepository[]>;
}

export const DEFAULT_BRANCH_PREFIX = 'pengy/';

/** Where a repository is looked for: this many folders below each folder of the chat. */
const SEARCH_DEPTH = 4;

/**
 * Written for `sh`, and without a single quote, so it can sit inside one. It prints one line for each repository found under the
 * folders it is given: folder, branch, changed files, commits no remote has, number of remotes. Reads only: no hooks, no locks.
 */
const SCRIPT = [
  `find "$@" -maxdepth ${SEARCH_DEPTH} -name .git -prune 2>/dev/null | while IFS= read -r marker; do`,
  'repository=$(dirname "$marker")',
  'inspect() { git -c core.fsmonitor=false -c core.hooksPath=/dev/null --no-optional-locks -C "$repository" "$@"; }',
  'changed=$(inspect status --porcelain=v1 --ignore-submodules=dirty 2>/dev/null | wc -l)',
  'branch=$(inspect symbolic-ref --short -q HEAD 2>/dev/null || echo "(detached)")',
  'remotes=$(inspect remote 2>/dev/null | wc -l)',
  'unpushed=0',
  'if inspect rev-parse -q --verify HEAD >/dev/null 2>&1; then unpushed=$(inspect rev-list --count HEAD --not --remotes 2>/dev/null); fi',
  'printf "%s\\t%s\\t%s\\t%s\\t%s\\n" "$repository" "$branch" "$changed" "${unpushed:-0}" "$remotes"',
  'done'
].join('\n');

/** A value as one word for a shell. */
export const quoted = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/** The shell command that lists the repositories under these folders. */
export function unsavedWorkCommand(folders: string[]): string {
  return `set -- ${folders.map(quoted).join(' ')}\n${SCRIPT}`;
}

/** The repositories that hold work, from what the command printed. A line that is not one is skipped. */
export function parseUnsavedWork(output: string): UnsavedRepository[] {
  const found: UnsavedRepository[] = [];
  for (const line of output.split('\n')) {
    const [folder, branch, changed, unpushed, remotes] = line.split('\t');
    const dirtyFiles = Number(changed);
    const unpushedCommits = Number(unpushed);
    if (!folder || !posix.isAbsolute(folder) || !Number.isInteger(dirtyFiles) || !Number.isInteger(unpushedCommits) || remotes === undefined) {
      continue;
    }

    if (dirtyFiles > 0 || unpushedCommits > 0) {
      found.push({ folder, branch: branch ?? '', dirtyFiles, unpushedCommits, hasRemote: Number(remotes) > 0 });
    }
  }

  return found;
}

/** The branch a chat saves its work to: the same for the chat's whole life, and apart from any other chat's. */
export function branchOf(chatId: string, prefix = DEFAULT_BRANCH_PREFIX): string {
  return `${prefix}${chatId.replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || 'chat'}`;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** One repository in a sentence: "/work/app (branch main): 3 files changed, 1 commit not pushed". */
export function describeRepository(repository: UnsavedRepository): string {
  const parts = [
    ...(repository.dirtyFiles ? [`${plural(repository.dirtyFiles, 'file', 'files')} not committed`] : []),
    ...(repository.unpushedCommits ? [`${plural(repository.unpushedCommits, 'commit', 'commits')} not pushed`] : []),
    ...(repository.hasRemote ? [] : ['no remote to push to'])
  ];

  return `${repository.folder} (branch ${repository.branch}): ${parts.join(', ')}`;
}

/** What stands in the chat's instructions while its computer is temporary. The same text every turn, so the prompt cache holds. */
export function unsavedWorkInstructions(branch: string): string {
  return [
    'This computer is temporary: when it stops, everything on it is gone unless it was pushed to a git remote.',
    `Keep your work on the branch ${branch} of each repository you change (create it the first time).`,
    `Commit after each change that works, and push with \`git push -u origin ${branch}\`.`,
    'Never push to any other branch, and never force-push.',
    'Files outside a repository are not kept either, except those in the outputs folder (see below): for anything else the user needs, say where it is and that it will be lost when the computer stops.'
  ].join(' ');
}

/** What the model is told when it is about to finish with work still unsaved. */
export function unsavedWorkNote(repositories: UnsavedRepository[], branch: string): string {
  const lines = repositories.map((repository) => `- ${describeRepository(repository)}`);
  const hasPushable = repositories.some((repository) => repository.hasRemote);

  return [
    'This computer is temporary, and this work is not saved anywhere else:',
    ...lines,
    hasPushable
      ? `Commit it, and push it to ${branch} (git push -u origin HEAD:${branch}), then tell the user. If the push is refused or needs approval you cannot get, do not try other ways round: tell the user what is unsaved and where.`
      : 'It cannot be pushed. Tell the user what is unsaved and where it is, and that it will be lost when the computer stops.'
  ].join('\n');
}

/** The repositories under these folders of this machine that hold work nowhere else has. Reads only. Empty where there is no `sh`. */
export function findUnsavedWorkHere(folders: string[]): Promise<UnsavedRepository[]> {
  if (process.platform === 'win32' || !folders.length) {
    return Promise.resolve([]);
  }

  return new Promise((resolve) => {
    execFile(
      'sh',
      ['-c', unsavedWorkCommand(folders)],
      { timeout: 60_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', env: scrubbedEnv() },
      (failure, stdout) => resolve(failure ? [] : parseUnsavedWork(stdout))
    );
  });
}
