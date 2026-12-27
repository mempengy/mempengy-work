import { activeProject, workspaceTree } from '../../../src/feature-api/renderer';

/** The folders reviews can be read from: the open project first, then every other project that has one. */
export function listCodeFolders(): string[] {
  const folders = new Set<string>();
  const current = activeProject()?.folderPath;
  if (current) {
    folders.add(current);
  }

  for (const project of workspaceTree.value.projects) {
    if (project.folderPath) {
      folders.add(project.folderPath);
    }
  }

  return [...folders];
}

export function folderName(path: string): string {
  const segments = path.split('/').filter(Boolean);

  return segments[segments.length - 1] ?? path;
}
