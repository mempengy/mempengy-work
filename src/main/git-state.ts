import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { FileChange, GitState } from '../shared/ipc';
import { gitRaw } from './agent/tools/git-tools';

const MAX_FILES = 100;
const MAX_BYTES = 300_000;

interface Entry {
  x: string;
  y: string;
  path: string;
}

/** Reads `git status --porcelain=v1 -z --branch`: a `## branch...upstream [ahead 1]` header, then `XY path` entries (a rename adds the old path as its own item). */
export function parseStatus(out: string): { header: string; entries: Entry[] } {
  const parts = out.split('\0');
  const header = parts.shift()?.replace(/^## /, '') ?? '';
  const entries: Entry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.length < 4) {
      continue;
    }

    const x = p[0];
    const y = p[1];
    entries.push({ x, y, path: p.slice(3) });
    if (x === 'R' || x === 'C') {
      i++;
    } // the next item is where it was renamed from
  }

  return { header, entries };
}

export function parseHeader(header: string): Pick<GitState, 'branch' | 'detached' | 'upstream' | 'ahead' | 'behind'> {
  if (/^No commits yet on /.test(header)) {
    return { branch: header.replace('No commits yet on ', '').trim(), detached: false, upstream: null, ahead: 0, behind: 0 };
  }

  if (/^HEAD \(no branch\)/.test(header)) {
    return { branch: null, detached: true, upstream: null, ahead: 0, behind: 0 };
  }

  const m = /^(.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/.exec(header);
  const flags = m?.[3] ?? '';

  return {
    branch: m?.[1] ?? null,
    detached: false,
    upstream: m?.[2] ?? null,
    ahead: Number(/ahead (\d+)/.exec(flags)?.[1] ?? 0),
    behind: Number(/behind (\d+)/.exec(flags)?.[1] ?? 0)
  };
}

/** A linked worktree has its own git directory, apart from the repository's shared one. */
async function isLinkedWorktree(root: string): Promise<boolean> {
  try {
    const [dir, common] = (await gitRaw(root, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'])).trim().split('\n');

    return !!dir && !!common && dir !== common;
  } catch {
    return false;
  }
}

/** The branch and uncommitted counts of a folder, or null when it is not a git repository (or git is missing). */
export async function gitState(root: string): Promise<GitState | null> {
  let out: string;
  try {
    out = await gitRaw(root, ['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=normal']);
  } catch {
    return null;
  }

  const { header, entries } = parseStatus(out);

  return {
    worktree: await isLinkedWorktree(root),
    ...parseHeader(header),
    staged: entries.filter((e) => e.x !== ' ' && e.x !== '?' && e.x !== '!').length,
    unstaged: entries.filter((e) => e.y !== ' ' && e.y !== '?' && e.y !== '!').length,
    untracked: entries.filter((e) => e.x === '?').length
  };
}

/** Where `git status` places a path: a folder of untracked files shows as `dir/`, and we want each file. */
async function expand(root: string, e: Entry): Promise<string[]> {
  if (!e.path.endsWith('/')) {
    return [e.path];
  }

  const out = await gitRaw(root, ['ls-files', '-z', '--others', '--exclude-standard', '--', e.path]);

  return out.split('\0').filter(Boolean);
}

/** Every uncommitted change against HEAD as before/after text. Binary and very large files are left out; at most 100 files. */
export async function gitChanges(root: string): Promise<FileChange[]> {
  let out: string;
  try {
    out = await gitRaw(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  } catch {
    return [];
  }

  const { entries } = parseStatus(`## x\0${out}`);
  const paths = new Map<string, Entry>();
  for (const e of entries) {
    for (const p of await expand(root, e)) {
      paths.set(p, e);
    }
  }

  const changes: FileChange[] = [];
  for (const [path, e] of [...paths].sort(([a], [b]) => a.localeCompare(b))) {
    if (changes.length >= MAX_FILES) {
      break;
    }

    if (e.x === '!' || e.y === '!') {
      continue;
    }

    const isNew = e.x === '?' || e.x === 'A' || e.x === 'R' || e.x === 'C';
    const before = isNew ? '' : await gitRaw(root, ['show', `HEAD:${path}`]).catch(() => null);
    if (before === null) {
      continue;
    }

    let after = '';
    let gone = e.x === 'D' || e.y === 'D';
    if (!gone) {
      const abs = join(root, path);
      const info = await stat(abs).catch(() => null);
      if (!info) {
        gone = true;
      } else if (!info.isFile() || info.size > MAX_BYTES) {
        continue;
      } else {
        after = await readFile(abs, 'utf8');
      }
    }

    if (before.length > MAX_BYTES || before.includes('\0') || after.includes('\0')) {
      continue;
    }

    if (before === after) {
      continue;
    }

    changes.push({ path, status: gone ? 'D' : isNew ? 'A' : 'M', before, after });
  }

  return changes;
}
