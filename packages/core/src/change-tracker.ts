import type { Dirent } from 'node:fs';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { FileChange, FileNode } from '@mempengy/shared/ipc';
import { rootFor } from './agent/roots';

const SKIP = new Set(['.git', 'node_modules', '.DS_Store', 'out', 'dist', '.venv', '__pycache__']);
const MAX_NODES = 500;
const MAX_BYTES = 512 * 1024;

/** Workspace tree, folders first, depth-first, capped so a huge folder cannot stall the UI. */
export function listTree(root: string): FileNode[] {
  const out: FileNode[] = [];
  const walk = (dir: string, depth: number) => {
    let ents: Dirent[];
    try {
      ents = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    ents.sort((left, right) => Number(right.isDirectory()) - Number(left.isDirectory()) || left.name.localeCompare(right.name));
    for (const e of ents) {
      if (out.length >= MAX_NODES) {
        return;
      }

      if (SKIP.has(e.name) || (e.name.startsWith('.') && e.isDirectory())) {
        continue;
      }

      const path = join(dir, e.name);
      out.push({ path: relative(root, path), name: e.name, dir: e.isDirectory(), depth });
      if (e.isDirectory() && depth < 6) {
        walk(path, depth + 1);
      }
    }
  };

  walk(root, 0);

  return out;
}

/** Map a path the agent used (virtual "/a.txt", relative, or absolute) to a real path inside the workspace, or null. */
export function inWorkspace(root: string, path: string): string | null {
  const real = isAbsolute(path) && path.startsWith(root + sep) ? path : resolve(root, path.replace(/^\/+/, ''));

  return real === root || real.startsWith(root + sep) ? real : null;
}

function read(path: string): string | null {
  try {
    if (!existsSync(path) || statSync(path).size > MAX_BYTES) {
      return null;
    }

    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** Remembers each file's content the first time a thread's agent is about to change it, so a diff can be shown later. */
export class ChangeTracker {
  private before = new Map<string, Map<string, string | null>>();

  /** Call before a write_file/edit_file runs. Only the first snapshot per file counts. */
  snapshot(threadId: string, root: string, path: string, folders: string[] = []) {
    const at = rootFor(root, folders, path);
    const real = inWorkspace(at.root, at.path);
    if (!real) {
      return;
    }

    const snapshot = this.before.get(threadId) ?? new Map();
    this.before.set(threadId, snapshot);
    if (!snapshot.has(real)) {
      snapshot.set(real, read(real));
    }
  }

  changes(threadId: string, root: string): FileChange[] {
    const out: FileChange[] = [];
    for (const [real, before] of this.before.get(threadId) ?? []) {
      const after = read(real);
      if (after === null || after === before) {
        continue;
      }

      out.push({ path: real.startsWith(root + sep) ? relative(root, real) : real, status: before === null ? 'A' : 'M', before: before ?? '', after });
    }

    return out;
  }

  forget(threadId: string) {
    this.before.delete(threadId);
  }
}
