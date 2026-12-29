// Projects as windows make and change them in the control plane. It has no folders, so a folder is only ever the address of a
// repository, which is kept on the project for its container to clone from (docs/container-contract.md, "Saved work").
import type { ThreadMode } from '@mempengy/shared/events';
import type { ProjectInfo, ProjectPatch } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import type { ProjectData } from '../../data/types';
import { isRemoteGitUrl, withoutRemoteSignIn } from '../../git-remote';
import { ProjectStore } from '../../projects';

/** The address to keep for what a window gave as a folder. Anything else it may give names a folder this server does not have. */
function remoteUrlFrom(folder: string): string {
  if (!isRemoteGitUrl(folder)) {
    throw new Error(copy.system.projects.notRepository(folder));
  }

  return withoutRemoteSignIn(folder);
}

export class ControlProjectStore extends ProjectStore {
  constructor(
    private readonly kept: ProjectData,
    /** Never made: only names where a folder would be. */
    scratchDir: string
  ) {
    // Whoever opens the store seeds the user's first workspace, and waits for it.
    super(kept, scratchDir, [], { isSeeding: false, mayUse: () => false });
  }

  /** Its container makes a folder for a project that names none. */
  override canHoldCode(_project: ProjectInfo): boolean {
    return true;
  }

  override async createProject(
    workspaceId: string,
    name: string,
    {
      instructions = '',
      folderPath = null,
      mode = 'work',
      extraFolders = []
    }: { instructions?: string; folderPath?: string | null; mode?: ThreadMode; extraFolders?: string[] } = {}
  ): Promise<ProjectInfo> {
    await this.ready();
    const [extra] = extraFolders.filter(Boolean);
    if (extra) {
      throw new Error(copy.system.projects.notYours(extra));
    }

    const remoteUrl = folderPath ? remoteUrlFrom(folderPath) : null;

    return this.kept.createProject({ workspaceId, name, instructions, folderPath: null, mode, extraFolders: [], remoteUrl });
  }

  /** A folder named in a patch links a repository; no folder leaves the link as it is, since a form sends none for a linked one. */
  override async updateProject(id: string, patch: ProjectPatch): Promise<void> {
    const project = await this.getProject(id);
    if (!project) {
      throw new Error(copy.system.projects.noProject);
    }

    const { name, instructions, workspaceId, allowedCommands, folderPath, extraFolders } = patch;
    // What was linked while the server had folders may stay or go, and nothing is added to it.
    const added = extraFolders?.find((folder) => !project.extraFolders.includes(folder));
    if (added) {
      throw new Error(copy.system.projects.notYours(added));
    }

    const isSameFolder = !folderPath || folderPath === project.folderPath;
    await this.kept.updateProject(id, {
      name,
      instructions,
      workspaceId,
      allowedCommands,
      extraFolders,
      ...(isSameFolder ? { folderPath: folderPath === undefined ? undefined : folderPath || null } : { folderPath: null, remoteUrl: remoteUrlFrom(folderPath) })
    });
  }
}
