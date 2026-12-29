import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { AS_CONFIGURED_ENV, gitExec, gitRaw } from '@mempengy/feature-api/main';
import { parseUnifiedDiff } from '@mempengy/shared/features/code-review/common/diff-parser';
import { parseGitRemoteUrl } from '@mempengy/shared/features/code-review/common/remote-url';
import type { DetectedRemote, DiffFile, GitRefsResult } from '@mempengy/shared/features/code-review/common/types';

export const WORKING_TREE_REF = '__WORKING_TREE__';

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

/** Validates a git revision so it can never inject CLI options or control characters. */
export function assertSafeRef(ref: string): string {
  const trimmed = ref.trim();
  if (!trimmed || trimmed.length > 200 || trimmed.startsWith('-') || /[\s\0]/.test(trimmed)) {
    throw new Error(`Invalid git revision: "${ref}"`);
  }

  return trimmed;
}

export async function listGitRefs(repoPath: string): Promise<GitRefsResult> {
  const folder = resolve(repoPath);
  const top = await gitRaw(folder, ['rev-parse', '--show-toplevel']);
  if (!top) {
    throw new Error('Selected folder is not a Git repository.');
  }

  // None of these needs another's answer, so they run together: one wait instead of five.
  const [currentOutput, branchesRaw, tagsRaw, statusRaw] = await Promise.all([
    gitRaw(folder, ['rev-parse', '--abbrev-ref', 'HEAD']),
    gitRaw(folder, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads', 'refs/remotes']),
    gitRaw(folder, ['tag', '--sort=-creatordate']),
    gitRaw(folder, ['status', '--porcelain=v1'])
  ]);
  const currentRaw = currentOutput.trim();
  const currentBranch = currentRaw && currentRaw !== 'HEAD' ? currentRaw : null;
  const branches = branchesRaw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.endsWith('/HEAD'));
  const tags = tagsRaw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 40);
  const hasUncommitted = Boolean(statusRaw.trim());

  return { repoPath: folder, currentBranch, branches, tags, hasUncommitted };
}

export async function detectGitRemotes(repoPath: string, knownGitLabHosts: readonly string[] = []): Promise<DetectedRemote[]> {
  const folder = resolve(repoPath);
  const candidates = await Promise.all(
    ['origin', 'upstream'].map(async (name) => {
      try {
        const res = await gitExec(folder, ['remote', 'get-url', name], { acceptExitCodes: [0, 2, 128], env: AS_CONFIGURED_ENV });
        const url = res.code === 0 ? res.stdout.trim() : '';

        return url ? parseGitRemoteUrl(url, knownGitLabHosts) : null;
      } catch {
        return null;
      }
    })
  );

  const seen = new Set<string>();
  const remotes: DetectedRemote[] = [];
  for (const remote of candidates) {
    if (!remote) {
      continue;
    }

    const key = `${remote.source}:${remote.host.toLowerCase()}:${remote.repoSlug.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      remotes.push(remote);
    }
  }

  return remotes;
}

export async function detectGitRemote(repoPath: string, knownGitLabHosts: readonly string[] = []): Promise<DetectedRemote | null> {
  const remotes = await detectGitRemotes(repoPath, knownGitLabHosts);

  return remotes[0] ?? null;
}

/** Resolves a local ref (branch, tag, HEAD~1, SHA) to its full 40-char commit SHA, or null if not resolvable. */
export async function resolveLocalCommitSha(repoPath: string, ref: string): Promise<string | null> {
  if (!ref || ref === WORKING_TREE_REF) {
    return null;
  }

  const folder = resolve(repoPath);
  try {
    const safeRef = assertSafeRef(ref);
    const res = await gitExec(folder, ['rev-parse', '--verify', `${safeRef}^{commit}`], { acceptExitCodes: [0, 1, 128] });
    const sha = res.code === 0 ? res.stdout.trim() : '';

    return /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/** Resolves the upstream remote tracking commit SHA for a local branch ref (if any), for detecting unpushed local commits. */
export async function resolveLocalUpstreamSha(repoPath: string, headRef: string): Promise<string | null> {
  if (!headRef || headRef === WORKING_TREE_REF) {
    return null;
  }

  const folder = resolve(repoPath);
  const safeRef = assertSafeRef(headRef);
  for (const candidate of [`${safeRef}@{u}`, `origin/${safeRef}`]) {
    try {
      const res = await gitExec(folder, ['rev-parse', '--verify', `${candidate}^{commit}`], { acceptExitCodes: [0, 1, 128] });
      const sha = res.code === 0 ? res.stdout.trim() : '';
      if (/^[0-9a-f]{40}$/i.test(sha)) {
        return sha;
      }
    } catch {
      // Try next candidate
    }
  }

  return null;
}

export async function loadLocalGitDiff(repoPath: string, baseRef: string, headRef: string): Promise<{ files: DiffFile[]; description: string }> {
  const folder = resolve(repoPath);
  const safeBase = assertSafeRef(baseRef);
  const isWorkingTree = headRef === WORKING_TREE_REF;

  if (isWorkingTree) {
    // gitRaw, not runGit: runGit cuts its output at 30,000 characters for the model, which would drop files from a long diff.
    const rawDiff = await gitRaw(folder, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '-U3', safeBase, '--', '.', ...LOCKFILE_EXCLUDES]);

    const files = parseUnifiedDiff(rawDiff);
    const untrackedRaw = await gitRaw(folder, ['ls-files', '--others', '--exclude-standard']);
    const untracked = untrackedRaw
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 40);

    for (const relPath of untracked) {
      const fullPath = join(folder, relPath);
      if (!existsSync(fullPath)) {
        continue;
      }

      try {
        const buffer = readFileSync(fullPath);
        if (buffer.includes(0)) {
          files.push({ path: relPath, status: 'added', additions: 0, deletions: 0, isBinary: true, hunks: [] });
          continue;
        }

        const contentLines = buffer.toString('utf8').replace(/\r\n/g, '\n').split('\n');
        files.push({
          path: relPath,
          status: 'added',
          additions: contentLines.length,
          deletions: 0,
          isBinary: false,
          hunks: [
            {
              header: `@@ -0,0 +1,${contentLines.length} @@`,
              oldStart: 0,
              oldCount: 0,
              newStart: 1,
              newCount: contentLines.length,
              lines: contentLines.map((content, index) => ({ kind: 'add', oldLine: null, newLine: index + 1, content }))
            }
          ]
        });
      } catch {
        // Ignore unreadable untracked files
      }
    }

    return { files, description: `Uncommitted changes against ${safeBase}` };
  }

  const safeHead = assertSafeRef(headRef);
  const [mergeBaseOutput, commits] = await Promise.all([
    gitRaw(folder, ['merge-base', safeBase, safeHead]),
    gitRaw(folder, ['log', '--no-color', '--format=- %h %s', '-n20', `${safeBase}..${safeHead}`])
  ]);
  const mergeBase = mergeBaseOutput.trim();
  const range = mergeBase ? `${safeBase}...${safeHead}` : `${safeBase}..${safeHead}`;
  const rawDiff = await gitRaw(folder, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '-U3', range, '--', '.', ...LOCKFILE_EXCLUDES]);

  const description = commits ? `Commits in ${safeHead} since ${safeBase}:\n${commits}` : `Comparing ${safeBase} to ${safeHead}`;

  return { files: parseUnifiedDiff(rawDiff), description };
}

/** Returns true when `sha` is already present as a commit object in `repoPath`. */
export async function hasLocalCommit(repoPath: string, sha: string): Promise<boolean> {
  const folder = resolve(repoPath);
  try {
    const safeSha = assertSafeRef(sha);
    const result = await gitExec(folder, ['cat-file', '-e', `${safeSha}^{commit}`], { acceptExitCodes: [0, 1, 128] });

    return result.code === 0;
  } catch {
    return false;
  }
}

function readWorkingTreeFileSafe(folder: string, filePath: string): string {
  const resolved = resolve(folder, filePath);
  if (resolved !== folder && !resolved.startsWith(`${folder}${sep}`)) {
    throw new Error('File path is outside the repository.');
  }

  if (!existsSync(resolved)) {
    return '';
  }

  const realFolder = realpathSync(folder);
  const realTarget = realpathSync(resolved);
  if (realTarget !== realFolder && !realTarget.startsWith(`${realFolder}${sep}`)) {
    throw new Error('File path resolves outside the repository.');
  }

  return readFileSync(realTarget, 'utf8');
}

/** Reads a slice of a file from a local git repository (used by read-only review runner tools). */
export async function readLocalFileRange(repoPath: string, filePath: string, startLine: number, endLine: number, ref?: string): Promise<string> {
  const folder = resolve(repoPath);
  const resolved = resolve(folder, filePath);
  if (resolved !== folder && !resolved.startsWith(`${folder}${sep}`)) {
    throw new Error('File path is outside the repository.');
  }

  let content = '';
  if (ref && ref !== WORKING_TREE_REF) {
    const safeRef = assertSafeRef(ref);
    const res = await gitExec(folder, ['show', `${safeRef}:${filePath}`], { acceptExitCodes: [0, 128] });
    content = res.code === 0 ? res.stdout : '';
  } else {
    content = readWorkingTreeFileSafe(folder, filePath);
  }

  if (!content) {
    return '(file not found)';
  }

  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const from = Math.max(1, startLine);
  const to = Math.min(lines.length, Math.max(from, endLine));

  return lines
    .slice(from - 1, to)
    .map((line, index) => `${String(from + index).padStart(4)} | ${line}`)
    .join('\n');
}

const MAX_EXPANDABLE_LINES = 50_000;

/** A file's text as a list of lines, without the empty one a final newline leaves. Null when it is too long to open. */
export function splitFileLines(content: string): string[] | null {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') {
    lines.pop();
  }

  return lines.length > MAX_EXPANDABLE_LINES ? null : lines;
}

/** The lines of a file as of `ref`, or as it is on disk for the working tree. Null when there is no such file. */
export async function readLocalFileLines(repoPath: string, filePath: string, ref: string): Promise<string[] | null> {
  const folder = resolve(repoPath);
  const resolved = resolve(folder, filePath);
  if (resolved !== folder && !resolved.startsWith(`${folder}${sep}`)) {
    throw new Error('File path is outside the repository.');
  }

  let content = '';
  if (ref !== WORKING_TREE_REF) {
    content = await gitRaw(folder, ['show', `${assertSafeRef(ref)}:${filePath}`]).catch(() => '');
  } else {
    content = readWorkingTreeFileSafe(folder, filePath);
  }

  return content ? splitFileLines(content) : null;
}

/** Searches the repository using `git grep` (fast, respects `.gitignore`, strictly read-only). */
export async function searchLocalRepo(repoPath: string, query: string, glob?: string, ref?: string): Promise<string> {
  const folder = resolve(repoPath);
  const trimmed = query.trim();
  if (!trimmed) {
    return '(empty query)';
  }

  const args = ['grep', '-n', '-I', '--fixed-strings', '-m', '30', '-e', trimmed];
  if (ref && ref !== WORKING_TREE_REF) {
    args.push(assertSafeRef(ref));
  }

  if (glob?.trim()) {
    args.push('--', glob.trim());
  }

  // `git grep` exits 1 when there are zero matches; only >1 indicates an actual failure.
  const res = await gitExec(folder, args, { acceptExitCodes: [0, 1] });
  if (res.code === 1 || !res.stdout) {
    return '(no matches)';
  }

  return res.stdout.split(/\r?\n/).filter(Boolean).slice(0, 60).join('\n');
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/\\/g, '/')
    .replace(/[.+^${}()|[\]]/g, '\\$&')
    .replace(/\*\*/g, '\0')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '.')
    .replace(/\0/g, '.*');

  return new RegExp(escaped, 'i');
}

/** Lists repository file paths matching a substring or glob pattern at `ref` (or working tree). */
export async function findFilesInRepo(repoPath: string, pattern: string, ref?: string): Promise<string> {
  const folder = resolve(repoPath);
  const trimmed = pattern.trim();
  const useTree = Boolean(ref && ref !== WORKING_TREE_REF);
  const args = useTree ? ['ls-tree', '-r', '--name-only', assertSafeRef(ref!)] : ['ls-files'];
  const res = await gitExec(folder, args, { acceptExitCodes: [0] });
  const files = res.stdout.split(/\r?\n/).filter(Boolean);

  if (!trimmed) {
    return files.length > 0 ? files.slice(0, 60).join('\n') : '(no files)';
  }

  const isGlob = /[*?]/.test(trimmed);
  const matcher = isGlob ? globToRegExp(trimmed) : null;
  const lower = trimmed.replace(/\\/g, '/').toLowerCase();
  const matches = files.filter((file) => (matcher ? matcher.test(file) : file.toLowerCase().includes(lower)));

  return matches.length > 0 ? matches.slice(0, 60).join('\n') : '(no matching files)';
}

export async function blameLocalFile(repoPath: string, filePath: string, startLine: number, endLine: number, ref?: string): Promise<string> {
  const folder = resolve(repoPath);
  const from = Math.max(1, startLine);
  const to = Math.max(from, Math.min(from + 40, endLine));
  const args = ['blame', '--date=short', '-L', `${from},${to}`];
  if (ref && ref !== WORKING_TREE_REF) {
    args.push(assertSafeRef(ref));
  }

  args.push('--', filePath);
  const out = await gitRaw(folder, args);

  return out || '(no blame output)';
}
