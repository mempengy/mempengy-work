// A project's folder in the container: cloned, with the saved work put back, when a chat first uses it. The user's folders elsewhere do
// not exist here, so a folder outside the workspace is replaced by the project's own.
import { mkdirSync } from 'node:fs';
import type { ProjectInfo } from '@mempengy/shared/ipc';
import { isWithin } from '../../folder-access';
import { ProjectStore } from '../../projects';
import type { ProjectData } from '../../data/types';
import type { SavedWorkKeeper } from './saved-work';

/** Where the project is cloned from. The control plane keeps it on the project (`remote_url`). */
export const remoteUrlOf = (project: ProjectInfo): string => project.remoteUrl ?? '';

export interface ProjectProgress {
  starting(chatId: string, name: string): void;
  restoring?(chatId: string): void;
  ready(chatId: string, notes: string[]): void;
  failed(chatId: string, message: string): void;
}

export class ContainerProjects extends ProjectStore {
  constructor(
    private readonly kept: ProjectData,
    private readonly root: string,
    private readonly keeper: SavedWorkKeeper,
    private readonly progress: ProjectProgress
  ) {
    super(kept, root, [], { isSeeding: false, mayUse: (folder) => isWithin(folder, root) });
  }

  override mainFolderOf(project: ProjectInfo): string {
    const isHere = project.folderPath && isWithin(project.folderPath, this.root);

    return super.mainFolderOf(isHere ? project : { ...project, folderPath: null });
  }

  override async rootOf(threadId: string): Promise<string> {
    const { taskId, project } = await this.kept.placeOf(threadId);
    // The project first: a chat that works in a worktree of its own has it only once the saved work is back.
    const folder = project ? await this.openProject(taskId, project) : undefined;

    return this.worktreeOf(taskId) ?? folder ?? super.rootOf(threadId);
  }

  override async openRepository(address: string): Promise<string | undefined> {
    const { projects } = await this.tree();
    const project = projects.find((candidate) => candidate.remoteUrl === address);

    return project && this.openProject(null, project);
  }

  /** `chatId` is the chat that waits for it, which is told how it goes. */
  private async openProject(chatId: string | null, project: ProjectInfo): Promise<string> {
    const folder = this.mainFolderOf(project);
    let isStarting = false;
    try {
      const remoteUrl = remoteUrlOf(project);
      const recordRemoteUrl = remoteUrl ? undefined : (pushedTo: string) => this.kept.recordRemoteUrl(project.id, pushedTo);
      const notes = await this.keeper.open({ projectId: project.id, folder, remoteUrl, recordRemoteUrl }, (phase) => {
        isStarting = true;
        if (chatId && phase === 'project') {
          this.progress.starting(chatId, project.name);
        } else if (chatId) {
          this.progress.restoring?.(chatId);
        }
      });
      if (chatId && isStarting) {
        this.progress.ready(chatId, notes);
      }
    } catch (error) {
      if (chatId) {
        this.progress.failed(chatId, (error as Error).message);
      }

      throw error;
    }

    mkdirSync(folder, { recursive: true });

    return folder;
  }
}
