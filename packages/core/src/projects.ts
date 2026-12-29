import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import type { Selectable, Transaction } from 'kysely';
import type { ThreadMode } from '@mempengy/shared/events';
import type { ProjectInfo, ProjectPatch, WorkspaceInfo, WorkspaceTree } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import { ownerChatOfAsync } from './chat-owner';
import { isWithin, realOf, type FolderRule } from './folder-access';
import { ProjectComputer } from './project-computer';
import { currentOwnerId } from './ownership';
import { MAX_INSTRUCTIONS } from './instructions';
import type { AppDatabase, AppDb, ProjectsTable, WorkspacesTable } from './domains';

type DbLike = AppDb | Transaction<AppDatabase>;

const parseList = (json: string): string[] => {
  try {
    const parsed = JSON.parse(json);

    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
};

const toWorkspace = (row: Selectable<WorkspacesTable>): WorkspaceInfo => ({
  id: row.id,
  name: row.name,
  createdAt: row.created_at
});

const toProject = (row: Selectable<ProjectsTable>): ProjectInfo => ({
  id: row.id,
  workspaceId: row.workspace_id,
  name: row.name,
  instructions: row.instructions,
  folderPath: row.folder_path,
  extraFolders: parseList(row.extra_folders),
  mode: row.mode,
  allowedCommands: parseList(row.allowed_commands),
  createdAt: row.created_at
});

/** A coding agent works in a real folder, so a code project cannot exist without one. */
export const CODE_NEEDS_FOLDER = copy.system.projects.needFolder;
const clean = (name: string, fallback: string) => name.trim().slice(0, 80) || fallback;
const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

function assertFits(instructions: string | undefined) {
  if (instructions !== undefined && instructions.length > MAX_INSTRUCTIONS) {
    throw new Error(copy.system.instructions.limit(MAX_INSTRUCTIONS.toLocaleString()));
  }
}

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
export class ProjectStore {
  private initPromise: Promise<void>;
  private readonly mayUse: FolderRule;
  private readonly ownDir: string;

  constructor(
    private readonly db: AppDb,
    private readonly dataDir: string,
    private readonly privateDirs: string[] = [],
    { isSeeding = true, mayUse = () => true, ownDir = dataDir }: ProjectStoreOptions = {}
  ) {
    this.mayUse = mayUse;
    this.ownDir = ownDir;
    this.initPromise = isSeeding ? this.seed().then(() => this.backfillWorkspaceIds()) : Promise.resolve();
  }

  /** Ensures initial workspace seeding and backfill have completed. Safe to await multiple times. */
  async ready(): Promise<void> {
    await this.initPromise;
  }

  /** Every chat belongs to a workspace: project chats follow their project, the rest go to the first one. */
  private async backfillWorkspaceIds(): Promise<void> {
    const firstWs = await this.db.selectFrom('workspaces').select('id').orderBy('created_at', 'asc').limit(1).executeTakeFirst();
    if (!firstWs) {
      return;
    }

    const withProject = await this.db
      .selectFrom('threads')
      .select(['id', 'project_id'])
      .where('workspace_id', 'is', null)
      .where('project_id', 'is not', null)
      .execute();

    for (const row of withProject) {
      const proj = await this.db.selectFrom('projects').select('workspace_id').where('id', '=', row.project_id!).executeTakeFirst();
      if (proj) {
        await this.db.updateTable('threads').set({ workspace_id: proj.workspace_id }).where('id', '=', row.id).execute();
      }
    }

    await this.db.updateTable('threads').set({ workspace_id: firstWs.id }).where('workspace_id', 'is', null).execute();
  }

  /** First run: a Personal workspace, and one project per folder that existing chats were using. */
  private async seed(): Promise<void> {
    const existing = await this.db.selectFrom('workspaces').select('id').limit(1).executeTakeFirst();
    if (existing) {
      return;
    }

    await this.db.transaction().execute(async (tx) => {
      const ws = await this.insertWorkspace(copy.system.projects.personal, tx);
      const rows = await tx
        .selectFrom('threads')
        .select('workspace')
        .distinct()
        .where('workspace', 'is not', null)
        .where('workspace', '!=', '')
        .where('project_id', 'is', null)
        .execute();
      for (const row of rows) {
        const folder = row.workspace!;
        const project = await this.insertProject({ workspaceId: ws.id, name: basename(folder) || folder, instructions: '', folderPath: folder }, tx);
        await tx.updateTable('threads').set({ project_id: project.id }).where('workspace', '=', folder).where('project_id', 'is', null).execute();
      }
    });
  }

  private async insertWorkspace(name: string, tx: DbLike = this.db): Promise<WorkspaceInfo> {
    const workspace = { id: randomUUID(), name: clean(name, copy.system.projects.workspace), created_at: Date.now() };
    await tx.insertInto('workspaces').values(workspace).execute();

    return { id: workspace.id, name: workspace.name, createdAt: workspace.created_at };
  }

  private async insertProject(
    {
      workspaceId,
      name,
      instructions,
      folderPath,
      mode = 'work'
    }: { workspaceId: string; name: string; instructions: string; folderPath: string | null; mode?: ThreadMode },
    tx: DbLike = this.db
  ): Promise<ProjectInfo> {
    const id = randomUUID();
    await tx
      .insertInto('projects')
      .values({
        id,
        workspace_id: workspaceId,
        name: clean(name, copy.system.projects.project),
        instructions,
        folder_path: folderPath,
        mode,
        created_at: Date.now()
      })
      .execute();
    const row = await tx.selectFrom('projects').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

    return toProject(row);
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

  async tree(): Promise<WorkspaceTree> {
    await this.ready();
    const ws = await this.db.selectFrom('workspaces').selectAll().orderBy('created_at', 'asc').execute();
    const ps = await this.db.selectFrom('projects').selectAll().orderBy('created_at', 'asc').execute();

    return { workspaces: ws.map(toWorkspace), projects: ps.map(toProject) };
  }

  async getProject(id: string): Promise<ProjectInfo | undefined> {
    await this.ready();
    const row = await this.db.selectFrom('projects').selectAll().where('id', '=', id).executeTakeFirst();

    return row ? toProject(row) : undefined;
  }

  async createWorkspace(name: string): Promise<WorkspaceInfo> {
    await this.ready();

    return this.insertWorkspace(name);
  }

  async renameWorkspace(id: string, name: string): Promise<void> {
    await this.ready();
    const result = await this.db
      .updateTable('workspaces')
      .set({ name: clean(name, copy.system.projects.workspace) })
      .where('id', '=', id)
      .executeTakeFirst();
    if (!result.numUpdatedRows) {
      throw new Error(copy.system.projects.noWorkspace);
    }
  }

  private async assertDeletable(id: string): Promise<void> {
    const row = await this.db
      .selectFrom('threads')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('project_id', '=', id)
      .executeTakeFirst();
    const chats = Number(row?.n ?? 0);
    if (chats && (await this.getProject(id))?.mode === 'code') {
      throw new Error(copy.system.projects.hasCodeChats(chats));
    }
  }

  async deleteWorkspace(id: string): Promise<void> {
    await this.ready();
    const countRow = await this.db
      .selectFrom('workspaces')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .executeTakeFirst();
    if (Number(countRow?.n ?? 0) <= 1) {
      throw new Error(copy.system.projects.keepOne);
    }

    const inside = (await this.tree()).projects.filter((project) => project.workspaceId === id);
    for (const project of inside) {
      await this.assertDeletable(project.id);
    }

    for (const project of inside) {
      await this.deleteProject(project.id);
    }

    const fallback = await this.db.selectFrom('workspaces').select('id').where('id', '!=', id).orderBy('created_at', 'asc').limit(1).executeTakeFirst();
    if (fallback) {
      await this.db.updateTable('threads').set({ workspace_id: fallback.id }).where('workspace_id', '=', id).execute();
    }

    await this.db.deleteFrom('workspaces').where('id', '=', id).execute();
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
    const ws = await this.db.selectFrom('workspaces').select('id').where('id', '=', workspaceId).executeTakeFirst();
    if (!ws) {
      throw new Error(copy.system.projects.noWorkspace);
    }

    if (mode === 'code' && !folderPath) {
      throw new Error(CODE_NEEDS_FOLDER);
    }

    const extra =
      (await this.computer.check(currentOwnerId(), workspaceId, { main: folderPath || null, extra: extraFolders, known: [] })) ??
      this.checkFolders(folderPath || null, extraFolders, []);
    const project = await this.insertProject({ workspaceId, name, instructions, folderPath: folderPath || null, mode });
    if (!extra.length) {
      return project;
    }

    await this.db
      .updateTable('projects')
      .set({ extra_folders: JSON.stringify(extra) })
      .where('id', '=', project.id)
      .execute();

    return { ...project, extraFolders: extra };
  }

  async updateProject(id: string, patch: ProjectPatch): Promise<void> {
    await this.ready();
    const project = await this.getProject(id);
    if (!project) {
      throw new Error(copy.system.projects.noProject);
    }

    if (project.mode === 'code' && patch.folderPath !== undefined && !patch.folderPath) {
      throw new Error(CODE_NEEDS_FOLDER);
    }

    assertFits(patch.instructions);
    const main = patch.folderPath !== undefined ? patch.folderPath || null : project.folderPath;
    const extra = patch.folderPath !== undefined || patch.extraFolders ? await this.checkedFolders(project, main, patch) : project.extraFolders;
    const next = {
      extra_folders: JSON.stringify(extra),
      name: patch.name !== undefined ? clean(patch.name, project.name) : project.name,
      instructions: patch.instructions ?? project.instructions,
      folder_path: main,
      workspace_id: patch.workspaceId ?? project.workspaceId,
      allowed_commands: patch.allowedCommands
        ? JSON.stringify([...new Set(patch.allowedCommands.map((command) => command.trim()).filter(Boolean))])
        : JSON.stringify(project.allowedCommands)
    };
    await this.db.updateTable('projects').set(next).where('id', '=', id).execute();
    if (next.workspace_id !== project.workspaceId) {
      await this.db.updateTable('threads').set({ workspace_id: next.workspace_id }).where('project_id', '=', id).execute();
    }
  }

  /** Its chats stay, outside any project. Files in app storage go with it; a linked folder is never touched. */
  async deleteProject(id: string): Promise<void> {
    await this.ready();
    await this.assertDeletable(id);
    await this.db.updateTable('threads').set({ project_id: null }).where('project_id', '=', id).execute();
    await this.db.deleteFrom('projects').where('id', '=', id).execute();
    this.removeAppFolder('projects', id);
  }

  /** Remembers a command prefix as always allowed in the chat's project. Does nothing for a chat outside any project. */
  async allowCommand(threadId: string, prefix: string): Promise<void> {
    const project = await this.projectOf(threadId);
    const key = prefix.trim();
    if (project && key && !project.allowedCommands.includes(key)) {
      await this.updateProject(project.id, { allowedCommands: [...project.allowedCommands, key] });
    }
  }

  async allowedCommandsOf(threadId: string | undefined): Promise<string[]> {
    return (threadId && (await this.projectOf(threadId))?.allowedCommands) || [];
  }

  async projectOf(threadId: string): Promise<ProjectInfo | undefined> {
    await this.ready();
    const taskId = await ownerChatOfAsync(this.db, threadId);
    const row = await this.db.selectFrom('threads').select('project_id').where('id', '=', taskId).executeTakeFirst();

    return row?.project_id ? this.getProject(row.project_id) : undefined;
  }

  /** Where the files are when they are on the person's computer: its folders, and how they are checked. */
  readonly computer = new ProjectComputer();

  /** A chat that works somewhere else than its project folder (a worker in its worktree). Set once at startup. */
  worktreeOf: (threadId: string) => string | null = () => null;

  /** Where this chat's agent works: the project's linked folder, else the project's storage, else the chat's own scratch directory. */
  async rootOf(threadId: string): Promise<string> {
    await this.ready();
    const taskId = await ownerChatOfAsync(this.db, threadId);
    const worktree = this.worktreeOf(taskId);
    if (worktree) {
      return worktree;
    }

    const project = await this.projectOf(threadId);
    const thread = await this.db.selectFrom('threads').select(['mode', 'owner_id', 'workspace_id']).where('id', '=', taskId).executeTakeFirst();
    if (thread?.mode === 'code' && !project?.folderPath) {
      throw new Error(copy.system.projects.chatNeedsFolder);
    }

    // The files are on the person's computer: it makes the folder when something first uses it.
    const onComputer = thread && this.computer.workingFolder(thread.owner_id, project?.workspaceId ?? thread.workspace_id ?? '', project, taskId);
    if (onComputer) {
      return onComputer;
    }

    const dir = project ? this.mainFolderOf(project) : this.scratchFolderOf(taskId);
    if (project?.folderPath) {
      this.assertUsable(dir);
      if (!existsSync(dir)) {
        throw new Error(copy.system.projects.folderGone(dir));
      }
    } else {
      mkdirSync(dir, { recursive: true });
    }

    return dir;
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
    const project = await this.projectOf(threadId);
    const all = project?.extraFolders ?? [];
    const taskId = await ownerChatOfAsync(this.db, threadId);
    const owner = (await this.db.selectFrom('threads').select('owner_id').where('id', '=', taskId).executeTakeFirst())?.owner_id ?? currentOwnerId();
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
