import { readFileSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { FileNode, IpcInvoke } from '../shared/ipc';
import { copy } from '../themes/active';
import { rootFor } from './agent/roots';
import { inWorkspace } from './agent/tools/doc-tools';
import { listTree } from './change-tracker';
import { gitChanges } from './git-state';
import type { ProjectStore } from './projects';
import { isTree, type SnapshotStore } from './snapshots';

const MAX_READ = 30_000_000;

type Result<K extends keyof IpcInvoke> = ReturnType<IpcInvoke[K]>;

/** The files of a chat's folders, as the window reads and changes them. Every path is kept inside those folders. */
export class WorkspaceFiles {
  constructor(
    private o: {
      projects: Pick<ProjectStore, 'rootOf' | 'foldersOf'>;
      snapshots: Pick<SnapshotStore, 'readAt'>;
      /** The folder open when no chat is given. */ openFolder: () => string | null;
    }
  ) {}

  /** The folder a chat works in, or the open folder when no chat is given. Null when it cannot be found. */
  root(threadId?: string): string | null {
    if (!threadId) {
      return this.o.openFolder();
    }

    try {
      return this.o.projects.rootOf(threadId);
    } catch {
      return null;
    }
  }

  /** A path from the interface, made safe in whichever of the chat's folders it names. Null when the chat has no folder. */
  locate(path: string, threadId?: string): string | null {
    const root = this.root(threadId);
    if (!root) {
      return null;
    }

    const at = rootFor(root, this.added(threadId).folders, path);

    return inWorkspace(at.root, at.path);
  }

  read(path: string, threadId?: string): Result<'files:read'> {
    const abs = this.need(path, threadId);
    const st = statSync(abs);
    if (!st.isFile()) {
      throw new Error(copy.system.files.notFile);
    }

    if (st.size > MAX_READ) {
      throw new Error(copy.system.files.tooLarge);
    }

    return { name: basename(abs), size: st.size, mtime: st.mtimeMs, bytes: new Uint8Array(readFileSync(abs)) };
  }

  delete(path: string, threadId?: string): void {
    const abs = this.need(path, threadId);
    // `locate` follows links in the root, so the root is compared the same way.
    if ([this.root(threadId)!, ...this.added(threadId).folders].some((r) => abs === r || abs === inWorkspace(r, '.'))) {
      throw new Error(copy.system.files.rootFolder);
    }

    rmSync(abs, { recursive: true, force: true });
  }

  /** Paths in the main folder are relative; an added folder's are absolute, as the agent writes them. */
  tree(threadId?: string): FileNode[] {
    const root = this.root(threadId);
    if (!root) {
      return [];
    }

    const { folders, missing } = this.added(threadId);
    if (!folders.length && !missing.length) {
      return listTree(root);
    }

    const group = (dir: string, folder: 'main' | 'added' | 'missing', files: FileNode[]): FileNode[] => [
      { path: dir, name: basename(dir), dir: true, depth: 0, folder },
      ...files.map((f) => ({ ...f, depth: f.depth + 1 }))
    ];

    return [
      ...group(root, 'main', listTree(root)),
      ...folders.flatMap((dir) =>
        group(
          dir,
          'added',
          listTree(dir).map((f) => ({ ...f, path: join(dir, f.path) }))
        )
      ),
      ...missing.flatMap((dir) => group(dir, 'missing', []))
    ];
  }

  async gitChanges(threadId: string): Promise<Result<'git:changes'>> {
    const root = this.root(threadId);
    if (!root) {
      return [];
    }

    const added = this.added(threadId).folders.map(async (dir) => (await gitChanges(dir)).map((c) => ({ ...c, path: join(dir, c.path) })));

    return (await Promise.all([gitChanges(root), ...added])).flat();
  }

  /** What one turn did to a file, from the snapshots taken at its start and end. */
  async turnChange(threadId: string, start: string, end: string, path: string): Promise<Result<'files:turnChange'>> {
    const root = this.root(threadId);
    if (!root || !isTree(start) || !isTree(end)) {
      return null;
    }

    const at = rootFor(root, this.added(threadId).folders, path);
    const [before, after] = await Promise.all([this.o.snapshots.readAt(at.root, start, at.path), this.o.snapshots.readAt(at.root, end, at.path)]);
    if (before === null && after === null) {
      return null;
    }

    return { path, status: before === null ? 'A' : after === null ? 'D' : 'M', before: before ?? '', after: after ?? '' };
  }

  private added(threadId?: string) {
    return threadId ? this.o.projects.foldersOf(threadId) : { folders: [], missing: [] };
  }

  private need(path: string, threadId?: string): string {
    const abs = this.locate(path, threadId);
    if (!abs) {
      throw new Error(copy.system.files.noFolder);
    }

    return abs;
  }
}
