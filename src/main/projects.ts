import { MAX_INSTRUCTIONS } from './instructions';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, resolve, sep } from 'node:path';
import { and, asc, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { ThreadMode } from '../shared/events';
import type { ProjectInfo, ProjectPatch, WorkspaceInfo, WorkspaceTree } from '../shared/ipc';
import { ownerChatOf } from './chat-owner';
import { orm } from './migrations';
import { projects, threads, workspaces } from './schema';
import { copy } from '../themes/active';

const parseList = (json: string): string[] => {
  try {
    const parsed = JSON.parse(json);

    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
};

const toProject = (row: typeof projects.$inferSelect): ProjectInfo => ({
  id: row.id,
  workspaceId: row.workspaceId,
  name: row.name,
  instructions: row.instructions,
  folderPath: row.folderPath,
  extraFolders: parseList(row.extraFolders),
  mode: row.mode,
  allowedCommands: parseList(row.allowedCommands),
  createdAt: row.createdAt
});

/** A coding agent works in a real folder, so a code project cannot exist without one. */
export const CODE_NEEDS_FOLDER = copy.system.projects.needFolder;
const clean = (name: string, fallback: string) => name.trim().slice(0, 80) || fallback;
const realOf = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

const within = (path: string, base: string) => path === base || path.startsWith(base.endsWith(sep) ? base : base + sep);
const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const firstWorkspaceFirst = [asc(workspaces.createdAt), asc(sql`rowid`)];

function assertFits(instructions: string | undefined) {
  if (instructions !== undefined && instructions.length > MAX_INSTRUCTIONS) {
    throw new Error(copy.system.instructions.limit(MAX_INSTRUCTIONS.toLocaleString()));
  }
}

/**
 * Workspaces hold projects; projects hold chats. A project needs no folder: its files live in app-managed workspace storage
 * (under `shared/`, so the sandbox can access them) unless the user links one. A chat outside any project gets a scratch directory of its own.
 */
export class ProjectStore {
  private orm;
  constructor(
    db: DatabaseSync,
    private dataDir: string,
    private privateDirs: string[] = []
  ) {
    this.orm = orm(db);
    this.seed();
    this.backfillWorkspaceIds();
  }

  /** Every chat belongs to a workspace: project chats follow their project, the rest go to the first one. */
  private backfillWorkspaceIds() {
    this.orm
      .update(threads)
      .set({ workspaceId: sql`(SELECT ${projects.workspaceId} FROM ${projects} WHERE ${projects.id} = ${threads.projectId})` })
      .where(and(isNull(threads.workspaceId), isNotNull(threads.projectId)))
      .run();
    this.orm
      .update(threads)
      .set({ workspaceId: sql`(SELECT ${workspaces.id} FROM ${workspaces} ORDER BY ${workspaces.createdAt}, rowid LIMIT 1)` })
      .where(isNull(threads.workspaceId))
      .run();
  }

  /** First run: a Personal workspace, and one project per folder that existing chats were using. */
  private seed() {
    if (this.orm.select({ id: workspaces.id }).from(workspaces).limit(1).get()) {
      return;
    }

    this.orm.transaction((tx) => {
      const ws = this.insertWorkspace(copy.system.projects.personal, tx);
      const rows = tx
        .selectDistinct({ workspace: threads.workspace })
        .from(threads)
        .where(and(isNotNull(threads.workspace), ne(threads.workspace, ''), isNull(threads.projectId)))
        .all();
      for (const row of rows) {
        const folder = row.workspace!;
        const project = this.insertProject({ workspaceId: ws.id, name: basename(folder) || folder, instructions: '', folderPath: folder }, tx);
        tx.update(threads)
          .set({ projectId: project.id })
          .where(and(eq(threads.workspace, folder), isNull(threads.projectId)))
          .run();
      }
    });
  }

  private insertWorkspace(name: string, tx: Pick<typeof this.orm, 'insert'> = this.orm): WorkspaceInfo {
    const workspace = { id: randomUUID(), name: clean(name, copy.system.projects.workspace), createdAt: Date.now() };
    tx.insert(workspaces).values(workspace).run();

    return workspace;
  }

  private insertProject(
    {
      workspaceId,
      name,
      instructions,
      folderPath,
      mode = 'work'
    }: { workspaceId: string; name: string; instructions: string; folderPath: string | null; mode?: ThreadMode },
    tx: Pick<typeof this.orm, 'insert'> = this.orm
  ): ProjectInfo {
    const row = tx
      .insert(projects)
      .values({ id: randomUUID(), workspaceId, name: clean(name, copy.system.projects.project), instructions, folderPath, mode, createdAt: Date.now() })
      .returning()
      .get();

    return toProject(row);
  }

  /**
   * The added folders as they will be saved, or a readable refusal. A new one must exist and lie outside the app's own data; no folder
   * of a project may sit inside another, or one file would have two addresses. One already saved may be missing for now.
   */
  private checkFolders(main: string | null, extra: string[], known: string[] = []): string[] {
    const out = [...new Set(extra.filter(Boolean).map((folder) => resolve(folder)))];
    const taken: [string, string][] = main ? [[main, realOf(main)]] : [];
    const off = [this.dataDir, ...this.privateDirs].map(realOf);
    for (const folder of out) {
      if (!known.includes(folder)) {
        if (!isAbsolute(folder) || !isFolder(folder)) {
          throw new Error(copy.system.projects.notFolder(folder));
        }

        if (realOf(folder) === resolve('/') || off.some((deniedFolder) => within(realOf(folder), deniedFolder))) {
          throw new Error(copy.system.projects.cannotAdd(folder));
        }
      }

      const real = realOf(folder);
      const clash = taken.find(([, row]) => within(real, row) || within(row, real));
      if (clash) {
        throw new Error(copy.system.projects.overlap(basename(folder), clash[0]));
      }

      taken.push([folder, real]);
    }

    return out;
  }

  tree(): WorkspaceTree {
    const ws = this.orm
      .select()
      .from(workspaces)
      .orderBy(...firstWorkspaceFirst)
      .all();
    const ps = this.orm
      .select()
      .from(projects)
      .orderBy(asc(projects.createdAt), asc(sql`rowid`))
      .all();

    return { workspaces: ws, projects: ps.map(toProject) };
  }

  getProject(id: string): ProjectInfo | undefined {
    const row = this.orm.select().from(projects).where(eq(projects.id, id)).get();

    return row ? toProject(row) : undefined;
  }

  createWorkspace(name: string) {
    this.insertWorkspace(name);
  }

  renameWorkspace(id: string, name: string) {
    this.orm
      .update(workspaces)
      .set({ name: clean(name, copy.system.projects.workspace) })
      .where(eq(workspaces.id, id))
      .run();
  }

  /** Deleting a workspace deletes its projects (and their app-storage files); their chats stay, outside any project, now in the first workspace. The last workspace cannot go. */
  /** A code project with chats cannot be deleted: its chats belong to the code it points at. */
  private assertDeletable(id: string) {
    const chats = this.orm
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(threads)
      .where(eq(threads.projectId, id))
      .get()!.n;
    if (chats && this.getProject(id)?.mode === 'code') {
      throw new Error(copy.system.projects.hasCodeChats(chats));
    }
  }

  deleteWorkspace(id: string) {
    const name = this.orm
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(workspaces)
      .get()!.n;
    if (name <= 1) {
      throw new Error(copy.system.projects.keepOne);
    }

    const inside = this.tree().projects.filter((project) => project.workspaceId === id);
    // Check every project first, so a refusal cannot leave the workspace half deleted.
    for (const project of inside) {
      this.assertDeletable(project.id);
    }

    for (const project of inside) {
      this.deleteProject(project.id);
    }

    this.orm
      .update(threads)
      .set({ workspaceId: sql`(SELECT ${workspaces.id} FROM ${workspaces} WHERE ${workspaces.id} != ${id} ORDER BY ${workspaces.createdAt}, rowid LIMIT 1)` })
      .where(eq(threads.workspaceId, id))
      .run();
    this.orm.delete(workspaces).where(eq(workspaces.id, id)).run();
  }

  createProject(
    workspaceId: string,
    name: string,
    {
      instructions = '',
      folderPath = null,
      mode = 'work',
      extraFolders = []
    }: { instructions?: string; folderPath?: string | null; mode?: ThreadMode; extraFolders?: string[] } = {}
  ): ProjectInfo {
    if (!this.orm.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).get()) {
      throw new Error(copy.system.projects.noWorkspace);
    }

    if (mode === 'code' && !folderPath) {
      throw new Error(CODE_NEEDS_FOLDER);
    }

    const extra = this.checkFolders(folderPath || null, extraFolders);
    const project = this.insertProject({ workspaceId, name, instructions, folderPath: folderPath || null, mode });
    if (!extra.length) {
      return project;
    }

    this.orm
      .update(projects)
      .set({ extraFolders: JSON.stringify(extra) })
      .where(eq(projects.id, project.id))
      .run();

    return { ...project, extraFolders: extra };
  }

  updateProject(id: string, patch: ProjectPatch) {
    const project = this.getProject(id);
    if (!project) {
      throw new Error(copy.system.projects.noProject);
    }

    if (project.mode === 'code' && patch.folderPath !== undefined && !patch.folderPath) {
      throw new Error(CODE_NEEDS_FOLDER);
    }

    assertFits(patch.instructions);
    const main = patch.folderPath !== undefined ? patch.folderPath || null : project.folderPath;
    const extra =
      patch.folderPath !== undefined || patch.extraFolders
        ? this.checkFolders(main, patch.extraFolders ?? project.extraFolders, project.extraFolders)
        : project.extraFolders;
    const next = {
      extraFolders: JSON.stringify(extra),
      name: patch.name !== undefined ? clean(patch.name, project.name) : project.name,
      instructions: patch.instructions ?? project.instructions,
      folderPath: main,
      workspaceId: patch.workspaceId ?? project.workspaceId,
      allowedCommands: patch.allowedCommands
        ? JSON.stringify([...new Set(patch.allowedCommands.map((command) => command.trim()).filter(Boolean))])
        : JSON.stringify(project.allowedCommands)
    };
    this.orm.update(projects).set(next).where(eq(projects.id, id)).run();
    if (next.workspaceId !== project.workspaceId) {
      this.orm.update(threads).set({ workspaceId: next.workspaceId }).where(eq(threads.projectId, id)).run();
    }
  }

  /** Its chats stay, outside any project. Files in app storage go with it; a linked folder is never touched. */
  deleteProject(id: string) {
    this.assertDeletable(id);
    this.orm.update(threads).set({ projectId: null }).where(eq(threads.projectId, id)).run();
    this.orm.delete(projects).where(eq(projects.id, id)).run();
    rmSync(join(this.dataDir, 'projects', id), { recursive: true, force: true });
  }

  /** Remembers a command prefix as always allowed in the chat's project. Does nothing for a chat outside any project. */
  allowCommand(threadId: string, prefix: string) {
    const project = this.projectOf(threadId);
    const key = prefix.trim();
    if (project && key && !project.allowedCommands.includes(key)) {
      this.updateProject(project.id, { allowedCommands: [...project.allowedCommands, key] });
    }
  }

  allowedCommandsOf(threadId: string | undefined): string[] {
    return (threadId && this.projectOf(threadId)?.allowedCommands) || [];
  }

  projectOf(threadId: string): ProjectInfo | undefined {
    const taskId = ownerChatOf(this.orm, threadId);
    const row = this.orm.select({ projectId: threads.projectId }).from(threads).where(eq(threads.id, taskId)).get();

    return row?.projectId ? this.getProject(row.projectId) : undefined;
  }

  /** A chat that works somewhere else than its project folder (a worker in its worktree). Set once at startup. */
  worktreeOf: (threadId: string) => string | null = () => null;

  /** Where this chat's agent works: the project's linked folder, else the project's storage, else the chat's own scratch directory. */
  rootOf(threadId: string): string {
    const taskId = ownerChatOf(this.orm, threadId);
    const worktree = this.worktreeOf(taskId);
    if (worktree) {
      return worktree;
    }

    const project = this.projectOf(threadId);
    const mode = this.orm.select({ mode: threads.mode }).from(threads).where(eq(threads.id, taskId)).get()?.mode;
    if (mode === 'code' && !project?.folderPath) {
      throw new Error(copy.system.projects.chatNeedsFolder);
    }

    const dir = project ? this.mainFolderOf(project) : this.scratchFolderOf(taskId);
    if (project?.folderPath) {
      if (!existsSync(dir)) {
        throw new Error(copy.system.projects.folderGone(dir));
      }
    } else {
      mkdirSync(dir, { recursive: true });
    }

    return dir;
  }

  /** A project's main folder: the linked one, else its storage in the app. */ mainFolderOf(project: ProjectInfo): string {
    return project.folderPath ?? join(this.dataDir, 'projects', project.id, 'files');
  }

  /** Where a chat outside any project keeps its files. It is there once the chat has used it. */
  scratchFolderOf(threadId: string): string {
    return join(this.dataDir, 'scratch', threadId);
  }

  /** The added folders this chat can reach: those that exist, those that are missing, and whether it may only read them. */
  foldersOf(threadId: string): { folders: string[]; missing: string[]; readOnly: boolean } {
    const all = this.projectOf(threadId)?.extraFolders ?? [];

    // A chat in a copy of the main folder (a worker's) edits that copy; writing to the user's other folders would break that isolation.
    return { folders: all.filter(isFolder), missing: all.filter((folder) => !isFolder(folder)), readOnly: !!this.worktreeOf(ownerChatOf(this.orm, threadId)) };
  }

  missingFolders(id: string): string[] {
    const project = this.getProject(id);

    return project ? [project.folderPath, ...project.extraFolders].filter((folder): folder is string => !!folder && !isFolder(folder)) : [];
  }

  instructionsOf(threadId: string): string {
    return this.projectOf(threadId)?.instructions.trim() ?? '';
  }

  forgetThread(threadId: string) {
    rmSync(join(this.dataDir, 'scratch', threadId), { recursive: true, force: true });
  }
}
