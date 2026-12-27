import type { DiffFile } from '@mempengy/shared/features/code-review/common/types';

export interface FileTreeFolder {
  kind: 'folder';
  /** Full folder path, used as a stable key. */
  path: string;
  /** Label shown in the tree. Single-child chains are merged, so this can hold several segments. */
  label: string;
  children: FileTreeNode[];
  fileCount: number;
}

export interface FileTreeLeaf {
  kind: 'file';
  file: DiffFile;
  name: string;
}

export type FileTreeNode = FileTreeFolder | FileTreeLeaf;

interface MutableFolder {
  path: string;
  label: string;
  folders: Map<string, MutableFolder>;
  files: FileTreeLeaf[];
}

function compareFolders(first: FileTreeFolder, second: FileTreeFolder): number {
  return first.label.localeCompare(second.label);
}

function compareLeaves(first: FileTreeLeaf, second: FileTreeLeaf): number {
  return first.name.localeCompare(second.name);
}

function createFolder(path: string, label: string): MutableFolder {
  return { path, label, folders: new Map(), files: [] };
}

function finalizeFolder(folder: MutableFolder): FileTreeFolder {
  let current = folder;
  let label = folder.label;

  // Merge a chain of folders that hold nothing but one folder, so deep Java packages take one row.
  while (current.files.length === 0 && current.folders.size === 1) {
    const [only] = [...current.folders.values()];
    label = label ? `${label}/${only.label}` : only.label;
    current = only;
  }

  const folders = [...current.folders.values()].map(finalizeFolder).sort(compareFolders);
  const files = [...current.files].sort(compareLeaves);
  const children: FileTreeNode[] = [...folders, ...files];
  const fileCount = folders.reduce((sum, child) => sum + child.fileCount, 0) + files.length;

  return { kind: 'folder', path: current.path, label, children, fileCount };
}

export function buildFileTree(files: readonly DiffFile[]): FileTreeNode[] {
  const root = createFolder('', '');

  for (const file of files) {
    const segments = file.path.split('/');
    const name = segments.pop() ?? file.path;
    let folder = root;
    let path = '';

    for (const segment of segments) {
      path = path ? `${path}/${segment}` : segment;
      let next = folder.folders.get(segment);
      if (!next) {
        next = createFolder(path, segment);
        folder.folders.set(segment, next);
      }

      folder = next;
    }

    folder.files.push({ kind: 'file', file, name });
  }

  const folders = [...root.folders.values()].map(finalizeFolder).sort(compareFolders);
  const rootFiles = [...root.files].sort(compareLeaves);

  return [...folders, ...rootFiles];
}

/** Files in the order the tree shows them, so J and K walk the list the way the eye reads it. */
export function flattenTreeFiles(nodes: readonly FileTreeNode[]): DiffFile[] {
  const result: DiffFile[] = [];
  for (const node of nodes) {
    if (node.kind === 'file') {
      result.push(node.file);
    } else {
      result.push(...flattenTreeFiles(node.children));
    }
  }

  return result;
}
