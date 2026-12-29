// Where a project's files are when they are on the person's computer and not on this server: the folders the server names for them,
// and how it checks them (it asks the computer).
import { posix } from 'node:path';
import type { ProjectInfo } from '@mempengy/shared/ipc';
import { checkComputerFolders } from './computer-folders';

export class ProjectComputer {
  /**
   * Where the owner's computer keeps projects, or nothing when the files are on this machine. A server that runs no commands itself
   * assumes the folder it started computers with until a computer says its own. Set once at startup.
   */
  rootOf: (ownerId: string, workspaceId: string) => string | undefined = () => undefined;

  /** False on a server that only coordinates: people's files are on their computers, never on this machine. Set once at startup. */
  canFilesBeHere = true;

  /** Asks the computer whether a folder is there. `undefined`: no computer can be asked just now. Set once at startup. */
  folderExistsOn: (ownerId: string, workspaceId: string, path: string) => Promise<boolean | undefined> = async () => undefined;

  /** A project's main folder: the linked one, else its place under the computer's project folder. */
  projectFolder(base: string, project: ProjectInfo): string {
    return project.folderPath ?? posix.join(base, 'projects', project.id, 'files');
  }

  scratchFolder(base: string, threadId: string): string {
    return posix.join(base, 'scratch', threadId);
  }

  /** The folder a chat works in on the computer, or nothing when its files are on this machine. The computer makes it when it is first used. */
  workingFolder(ownerId: string, workspaceId: string, project: ProjectInfo | undefined, threadId: string): string | undefined {
    const base = this.rootOf(ownerId, workspaceId);
    if (!base) {
      return undefined;
    }

    return project ? this.projectFolder(base, project) : this.scratchFolder(base, threadId);
  }

  /** The folders of a project, checked on the computer. Nothing when the files are on this machine, so the caller checks them there. */
  async check(ownerId: string, workspaceId: string, folders: { main: string | null; extra: string[]; known: string[] }): Promise<string[] | undefined> {
    if (!this.rootOf(ownerId, workspaceId)) {
      return undefined;
    }

    return checkComputerFolders(folders.main, folders.extra, folders.known, (path) => this.folderExistsOn(ownerId, workspaceId, path));
  }

  /** Which of these folders are there, asked of the computer. A computer that cannot be asked is taken to have them. Nothing when the files are on this machine. */
  async areThere(ownerId: string, workspaceId: string, folders: string[]): Promise<boolean[] | undefined> {
    if (!this.rootOf(ownerId, workspaceId)) {
      return undefined;
    }

    return Promise.all(folders.map(async (folder) => (await this.folderExistsOn(ownerId, workspaceId, folder)) !== false));
  }
}
