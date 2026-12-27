import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import type { FileNode, IpcInvoke } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import { rootFor } from './agent/roots';
import { inWorkspace } from './agent/folder-paths';
import type { WorkspaceGit, WorkspaceTree } from './workspace';
import type { ProjectStore } from './projects';
import { isTree, type SnapshotStore } from './snapshots';

const MAX_READ = 30_000_000;

type Result<Channel extends keyof IpcInvoke> = ReturnType<IpcInvoke[Channel]>;

/** The files of a chat's folders, as the window reads and changes them. Every path is kept inside those folders. */
export class WorkspaceFiles {
  constructor(
    private options: {
      projects: Pick<ProjectStore, 'rootOf' | 'foldersOf'>;
      snapshots: Pick<SnapshotStore, 'readAt'>;
      tree: WorkspaceTree;
      git: Pick<WorkspaceGit, 'changes'>;
      /** The folder open when no chat is given. */ openFolder: () => string | null;
    }
  ) {}

  /** The folder a chat works in, or the open folder when no chat is given. Null when it cannot be found. */
  async root(threadId?: string): Promise<string | null> {
    if (!threadId) {
      return this.options.openFolder();
    }

    try {
      return await this.options.projects.rootOf(threadId);
    } catch {
      return null;
    }
  }

  /** A path from the interface, made safe in whichever of the chat's folders it names. Null when the chat has no folder. */
  async locate(path: string, threadId?: string): Promise<string | null> {
    const root = await this.root(threadId);
    if (!root) {
      return null;
    }

    const at = rootFor(root, (await this.added(threadId)).folders, path);

    return inWorkspace(at.root, at.path);
  }

  async read(path: string, threadId?: string): Promise<Awaited<Result<'files:read'>>> {
    const abs = await this.need(path, threadId);
    const st = statSync(abs);
    if (!st.isFile()) {
      throw new Error(copy.system.files.notFile);
    }

    if (st.size > MAX_READ) {
      throw new Error(copy.system.files.tooLarge);
    }

    return { name: basename(abs), size: st.size, mtime: st.mtimeMs, bytes: new Uint8Array(readFileSync(abs)) };
  }

  async upload(path: string, bytes: Uint8Array, threadId?: string): Promise<{ path: string; size: number }> {
    if (bytes.byteLength > MAX_READ) {
      throw new Error(copy.system.files.tooLarge);
    }

    const root = await this.root(threadId);
    if (!root) {
      throw new Error(copy.system.openFolderFirst);
    }

    const realRoot = inWorkspace(root, '.');
    const abs = inWorkspace(root, path);
    const rel = relative(realRoot, abs);
    if (!rel || rel === '.' || rel.split(sep).includes('.git')) {
      throw new Error(copy.system.files.notFile);
    }

    mkdirSync(dirname(abs), { recursive: true });
    const temp = `${abs}.upload.${Date.now()}.tmp`;
    writeFileSync(temp, bytes);
    renameSync(temp, abs);

    return { path: rel.split(sep).join('/'), size: bytes.byteLength };
  }

  async delete(path: string, threadId?: string): Promise<void> {
    const abs = await this.need(path, threadId);
    const root = await this.root(threadId);
    const added = await this.added(threadId);
    // `locate` follows links in the root, so the root is compared the same way.
    if ([root!, ...added.folders].some((dir) => abs === dir || abs === inWorkspace(dir, '.'))) {
      throw new Error(copy.system.files.rootFolder);
    }

    rmSync(abs, { recursive: true, force: true });
  }

  /** Paths in the main folder are relative; an added folder's are absolute, as the agent writes them. */
  async tree(threadId?: string): Promise<FileNode[]> {
    const root = await this.root(threadId);
    if (!root) {
      return [];
    }

    const { folders, missing } = await this.added(threadId);
    if (!folders.length && !missing.length) {
      return this.options.tree.list(root);
    }

    const { tree } = this.options;
    const [mainTree, addedTrees] = await Promise.all([tree.list(root), Promise.all(folders.map((dir) => tree.list(dir)))]);
    const group = (dir: string, folder: 'main' | 'added' | 'missing', files: FileNode[]): FileNode[] => [
      { path: dir, name: basename(dir), dir: true, depth: 0, folder },
      ...files.map((file) => ({ ...file, depth: file.depth + 1 }))
    ];

    return [
      ...group(root, 'main', mainTree),
      ...folders.flatMap((dir, i) =>
        group(
          dir,
          'added',
          addedTrees[i].map((file) => ({ ...file, path: join(dir, file.path) }))
        )
      ),
      ...missing.flatMap((dir) => group(dir, 'missing', []))
    ];
  }

  async gitChanges(threadId: string): Promise<Result<'git:changes'>> {
    const root = await this.root(threadId);
    if (!root) {
      return [];
    }

    const added = (await this.added(threadId)).folders.map(async (dir) => {
      const changes = await this.options.git.changes(dir);

      return changes.map((change) => ({ ...change, path: join(dir, change.path) }));
    });

    const perFolder = await Promise.all([this.options.git.changes(root), ...added]);

    return perFolder.flat();
  }

  /** What one turn did to a file, from the snapshots taken at its start and end. */
  async turnChange(threadId: string, start: string, end: string, path: string): Promise<Result<'files:turnChange'>> {
    const root = await this.root(threadId);
    if (!root || !isTree(start) || !isTree(end)) {
      return null;
    }

    const at = rootFor(root, (await this.added(threadId)).folders, path);
    const [before, after] = await Promise.all([this.options.snapshots.readAt(at.root, start, at.path), this.options.snapshots.readAt(at.root, end, at.path)]);
    if (before === null && after === null) {
      return null;
    }

    let status: 'A' | 'D' | 'M' = 'M';
    if (before === null) {
      status = 'A';
    } else if (after === null) {
      status = 'D';
    }

    return { path, status, before: before ?? '', after: after ?? '' };
  }

  private async added(threadId?: string) {
    return threadId ? this.options.projects.foldersOf(threadId) : { folders: [], missing: [] };
  }

  private async need(path: string, threadId?: string): Promise<string> {
    const abs = await this.locate(path, threadId);
    if (!abs) {
      throw new Error(copy.system.files.noFolder);
    }

    return abs;
  }
}
