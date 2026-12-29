/** What code projects work on: a folder, or a repository where the host has no folders. */
import type { ProjectInfo } from '@mempengy/shared/ipc';
import { baseName, capabilitiesForPlace } from './library';
import { webSession } from '../transport/web-session';

/** The host runs each person's agent in a container of its own: code projects are repositories, and there are no computers or folders to choose. */
export function hasRepositoryProjects(place: string | null): boolean {
  // With no place it is the host this window came from: a server told a browser what it can do when the page opened, and the desktop app has folders.
  const capabilities = place ? capabilitiesForPlace(place) : webSession.value?.capabilities;

  return capabilities?.includes('repositoryProjects') ?? false;
}

/** What a project works on: its folder, or the repository it is cloned from where the host has no folders. */
export const sourceOf = (project: Pick<ProjectInfo, 'folderPath' | 'remoteUrl'> | null | undefined): string | null =>
  project?.folderPath ?? project?.remoteUrl ?? null;

/** That source by its last part: a folder's name, or a repository's. */
export function sourceName(project: Pick<ProjectInfo, 'folderPath' | 'remoteUrl'> | null | undefined): string | null {
  if (project?.folderPath) {
    return baseName(project.folderPath);
  }

  return project?.remoteUrl ? (project.remoteUrl.split(/[/:]/).filter(Boolean).pop() ?? project.remoteUrl).replace(/\.git$/, '') : null;
}
