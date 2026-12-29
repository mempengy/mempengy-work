import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import type { ThreadMode } from '@mempengy/shared/events';
import type { ProjectInfo, ProjectPatch, WorkspaceInfo, WorkspaceTree } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import type { ProjectData } from './data/types';
import { isWithin, realOf, type FolderRule } from './folder-access';
import { ProjectComputer } from './project-computer';
import { currentOwnerId } from './ownership';

/** A coding agent works in a real folder, so a code project cannot exist without one. */
export const CODE_NEEDS_FOLDER = copy.system.projects.needFolder;
const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

export interface ProjectStoreOptions {
  /** False for a further store on a database that `openLibrary` has set up: a second user's starts empty, and none seeds twice. */
  isSeeding?: boolean;
  /** Which folders of this machine the user may work in. Left out, any (the single-user app). */
  mayUse?: FolderRule;
  /** Where this user's chats and projects with no linked folder keep files. Left out, the data folder. What is already in the data folder stays there. */
  ownDir?: string;
}

/**
 * Workspaces hold projects; projects hold chats. A project needs no folder: its files live in app-managed workspace storage
 * (under `shared/`, so the sandbox can access them) unless the user links one. A chat outside any project gets a scratch directory of its own.
 */
/**
 * Workspaces hold projects; projects hold chats. A project needs no folder: its files live in app-managed workspace storage
 * (under `shared/`, so the sandbox can access them) unless the user links one. A chat outside any project gets a scratch directory of its own.
 */
export class ProjectStore {
  private initPromise: Promise<void>;
  private readonly mayUse: FolderRule;
  private readonly ownDir: string;

  constructor(
    private readonly projectData: ProjectData,
    private readonly dataDir: string,
    private readonly privateDirs: string[] = [],
    { isSeeding = true, mayUse = () => true, ownDir = dataDir }: ProjectStoreOptions = {}
  ) {
    this.mayUse = mayUse;
    this.ownDir = ownDir;
    this.initPromise = isSeeding ? projectData.seed() : Promise.resolve();
  }

  /** Ensures initial workspace seeding and backfill have completed. Safe to await multiple times. */
  async ready(): Promise<void> {
    await this.initPromise;
  }

  /** Whether a folder is on this machine and the user may work in it: what must hold before anything here reads or runs in it by itself. */
  isHere(folder: string, workspaceId = ''): boolean {
    return this.computer.canFilesBeHere && !this.computer.rootOf(currentOwnerId(), workspaceId) && this.mayUse(folder);
  }

  /** Whether the user may work in a folder: any of their own computer's, and of this machine's only those that are theirs. */
  canUse(folder: string, workspaceId = ''): boolean {
    return !!this.computer.rootOf(currentOwnerId(), workspaceId) || this.mayUse(folder);
  }

  /** The folder open in the window, if the user may work in it. */
  usableFolder(folder: string | null): string | null {
    return folder && this.canUse(folder) ? folder : null;
  }

  private assertUsable(folder: string) {
    if (!this.mayUse(folder)) {
      throw new Error(copy.system.projects.notYours(folder));
    }
  }

  private checkFolders(main: string | null, extra: string[], known: string[] = []): string[] {
    for (const folder of [...(main ? [main] : []), ...extra.filter(Boolean)]) {
      this.assertUsable(folder);
    }

    const out = [...new Set(extra.filter(Boolean).map((folder) => resolve(folder)))];
    const taken: [string, string][] = main ? [[main, realOf(main)]] : [];
    const off = [this.dataDir, ...this.privateDirs].map(realOf);
    for (const folder of out) {
      if (!known.includes(folder)) {
        if (!isAbsolute(folder) || !isFolder(folder)) {
          throw new Error(copy.system.projects.notFolder(folder));
        }

        if (realOf(folder) === resolve('/') || off.some((deniedFolder) => isWithin(realOf(folder), deniedFolder))) {
          throw new Error(copy.system.projects.cannotAdd(folder));
        }
      }

      const real = realOf(folder);
      const clash = taken.find(([, row]) => isWithin(real, row) || isWithin(row, real));
      if (clash) {
        throw new Error(copy.system.projects.overlap(basename(folder), clash[0]));
      }

      taken.push([folder, real]);
    }

    return out;
  }

  /** The added folders of a project being changed, checked where the files are. */
  private async checkedFolders(project: ProjectInfo, main: string | null, patch: ProjectPatch): Promise<string[]> {
    const workspaceId = patch.workspaceId ?? project.workspaceId;
    const extra = patch.extraFolders ?? project.extraFolders;
    const known = [...project.extraFolders, ...(project.folderPath ? [project.folderPath] : [])];

    return (await this.computer.check(currentOwnerId(), workspaceId, { main, extra, known })) ?? this.checkFolders(main, extra, project.extraFolders);
  }

  /** Whether a project has somewhere for its chats' code to be: here, a folder that was linked. */
  canHoldCode(project: ProjectInfo): boolean {
    return !!project.folderPath;
  }

  /** The clone of the user's project with this address, for work that belongs to no chat. Undefined where projects are folders. */
  async openRepository(_address: string): Promise<string | undefined> {
    return undefined;
  }

  async tree(): Promise<WorkspaceTree> {
    await this.ready();

    return this.projectData.tree();
  }

  async getProject(id: string): Promise<ProjectInfo | undefined> {
    await this.ready();
    const project = await this.projectData.get(id);

    return project ?? undefined;
  }

  async createWorkspace(name: string): Promise<WorkspaceInfo> {
    await this.ready();

    return this.projectData.createWorkspace(name);
  }

  async renameWorkspace(id: string, name: string): Promise<void> {
    await this.ready();
    await this.projectData.renameWorkspace(id, name);
  }

  async deleteWorkspace(id: string): Promise<void> {
    await this.ready();
    for (const projectId of await this.projectData.deleteWorkspace(id)) {
      this.removeAppFolder('projects', projectId);
    }
  }

  async createProject(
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
    if (mode === 'code' && !folderPath) {
      throw new Error(CODE_NEEDS_FOLDER);
    }

    const extra =
      (await this.computer.check(currentOwnerId(), workspaceId, { main: folderPath || null, extra: extraFolders, known: [] })) ??
      this.checkFolders(folderPath || null, extraFolders, []);

    return this.projectData.createProject({ workspaceId, name, instructions, folderPath: folderPath || null, mode, extraFolders: extra });
  }

  async updateProject(id: string, patch: ProjectPatch): Promise<void> {
    const project = await this.getProject(id);
    if (!project) {
      throw new Error(copy.system.projects.noProject);
    }

    if (project.mode === 'code' && patch.folderPath !== undefined && !patch.folderPath) {
      throw new Error(CODE_NEEDS_FOLDER);
    }

    const folderPath = patch.folderPath !== undefined ? patch.folderPath || null : undefined;
    const extraFolders =
      patch.folderPath !== undefined || patch.extraFolders
        ? await this.checkedFolders(project, folderPath !== undefined ? folderPath : project.folderPath, patch)
        : undefined;
    const { name, instructions, workspaceId, allowedCommands } = patch;
    await this.projectData.updateProject(id, { name, instructions, workspaceId, allowedCommands, folderPath, extraFolders });
  }

  /** Its chats stay, outside any project. Files in app storage go with it; a linked folder is never touched. */
  async deleteProject(id: string): Promise<void> {
    await this.ready();
    await this.projectData.deleteProject(id);
    this.removeAppFolder('projects', id);
  }

  /** Remembers a command prefix as always allowed in the chat's project. Does nothing for a chat outside any project. */
  async allowCommand(threadId: string, prefix: string): Promise<void> {
    await this.ready();
    await this.projectData.allowCommand(threadId, prefix);
  }

  async allowedCommandsOf(threadId: string | undefined): Promise<string[]> {
    return (threadId && (await this.projectOf(threadId))?.allowedCommands) || [];
  }

  async projectOf(threadId: string): Promise<ProjectInfo | undefined> {
    await this.ready();
    const { project } = await this.projectData.placeOf(threadId);

    return project ?? undefined;
  }

  /** Where the files are when they are on the person's computer: its folders, and how they are checked. */
  readonly computer = new ProjectComputer();

  /** A chat that works somewhere else than its project folder (a worker in its worktree). Set once at startup. */
  worktreeOf: (threadId: string) => string | null = () => null;

  /** Where this chat's agent works: the project's linked folder, else the project's storage, else the chat's own scratch directory. */
  async rootOf(threadId: string): Promise<string> {
    await this.ready();
    const { taskId, chat, project } = await this.projectData.placeOf(threadId);
    const worktree = this.worktreeOf(taskId);
    if (worktree) {
      return worktree;
    }

    if (chat?.mode === 'code' && !project?.folderPath) {
      throw new Error(copy.system.projects.chatNeedsFolder);
    }

    // The files are on the person's computer: it makes the folder when something first uses it.
    const onComputer = chat && this.computer.workingFolder(chat.ownerId, project?.workspaceId ?? chat.workspaceId ?? '', project ?? undefined, taskId);
    if (onComputer) {
      return onComputer;
    }

    const dir = project ? this.mainFolderOf(project) : this.scratchFolderOf(taskId);
    this.prepareFolder(dir, !!project?.folderPath);

    return dir;
  }

  /** A linked folder must be the user's and still there; the app's own is made when first used. */
  private prepareFolder(dir: string, isLinked: boolean): void {
    if (!isLinked) {
      mkdirSync(dir, { recursive: true });

      return;
    }

    this.assertUsable(dir);
    if (!existsSync(dir)) {
      throw new Error(copy.system.projects.folderGone(dir));
    }
  }

  /** A project's main folder: the linked one, else its storage in the app (or on the person's computer). */
  mainFolderOf(project: ProjectInfo): string {
    const base = this.computer.rootOf(currentOwnerId(), project.workspaceId);
    if (base) {
      return this.computer.projectFolder(base, project);
    }

    return project.folderPath ?? join(this.appFolder('projects', project.id), 'files');
  }

  /** Where a chat outside any project keeps its files. It is there once the chat has used it. */
  scratchFolderOf(threadId: string): string {
    const base = this.computer.rootOf(currentOwnerId(), '');
    if (base) {
      return this.computer.scratchFolder(base, threadId);
    }

    return this.appFolder('scratch', threadId);
  }

  /** A folder the app made for a chat or a project: in the user's own area, or where it was before there were any. */
  private appFolder(kind: 'projects' | 'scratch', id: string): string {
    const earlier = join(this.dataDir, kind, id);

    return existsSync(earlier) ? earlier : join(this.ownDir, kind, id);
  }

  private removeAppFolder(kind: 'projects' | 'scratch', id: string) {
    for (const dir of new Set([this.dataDir, this.ownDir])) {
      rmSync(join(dir, kind, id), { recursive: true, force: true });
    }
  }

  /** The added folders this chat can reach: those that exist, those that are missing, and whether it may only read them. */
  async foldersOf(threadId: string): Promise<{ folders: string[]; missing: string[]; readOnly: boolean }> {
    await this.ready();
    const { taskId, chat, project } = await this.projectData.placeOf(threadId);
    const all = project?.extraFolders ?? [];
    const owner = chat?.ownerId ?? currentOwnerId();
    const isThere = (await this.computer.areThere(owner, project?.workspaceId ?? '', all)) ?? all.map((folder) => this.isUsableFolder(folder));

    // A chat in a copy of the main folder (a worker's) edits that copy; writing to the user's other folders would break that isolation.
    return { folders: all.filter((_, i) => isThere[i]), missing: all.filter((_, i) => !isThere[i]), readOnly: !!this.worktreeOf(taskId) };
  }

  private isUsableFolder(folder: string): boolean {
    return isFolder(folder) && this.mayUse(folder);
  }

  async missingFolders(id: string): Promise<string[]> {
    const project = await this.getProject(id);
    const folders = project ? [project.folderPath, ...project.extraFolders].filter((folder): folder is string => !!folder) : [];
    const isThere = project
      ? ((await this.computer.areThere(currentOwnerId(), project.workspaceId, folders)) ?? folders.map((folder) => this.isUsableFolder(folder)))
      : [];

    return folders.filter((_, i) => !isThere[i]);
  }

  async instructionsOf(threadId: string): Promise<string> {
    return (await this.projectOf(threadId))?.instructions.trim() ?? '';
  }

  forgetThread(threadId: string) {
    this.removeAppFolder('scratch', threadId);
  }
}
