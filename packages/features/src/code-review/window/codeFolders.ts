import { activeProject, sourceName, sourceOf, workspaceTree } from '@mempengy/feature-api/renderer';

/** Where reviews can be read from, the open project first: each project's folder, or its repository's address on a server that has no folders. */
export function listCodeFolders(): string[] {
  const sources = [sourceOf(activeProject()), ...workspaceTree.value.projects.map(sourceOf)];

  return [...new Set(sources.filter((source) => source !== null))];
}

const isAddress = (source: string) => /^[a-z+]+:\/\//i.test(source) || /^[^/\\]+@[^/]+:/.test(source);

export const folderName = (source: string): string =>
  sourceName(isAddress(source) ? { folderPath: null, remoteUrl: source } : { folderPath: source, remoteUrl: null }) ?? source;
