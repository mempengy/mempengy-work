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
    const v = JSON.parse(json);

    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

const toProject = (r: typeof projects.$inferSelect): ProjectInfo => ({
  id: r.id,
  workspaceId: r.workspaceId,
  name: r.name,
  instructions: r.instructions,
  folderPath: r.folderPath,
  extraFolders: parseList(r.extraFolders),
  mode: r.mode,
  allowedCommands: parseList(r.allowedCommands),
  createdAt: r.createdAt
});

/** A coding agent works in a real folder, so a code project cannot exist without one. */
export const CODE_NEEDS_FOLDER = copy.system.projects.needFolder;
const clean = (n: string, fallback: string) => n.trim().slice(0, 80) || fallback;
const realOf = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

const within = (p: string, base: string) => p === base || p.startsWith(base.endsWith(sep) ? base : base + sep);
const isFolder = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const firstWorkspaceFirst = [asc(workspaces.createdAt), asc(sql`rowid`)];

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
      for (const r of rows) {
        const folder = r.workspace!;
        const p = this.insertProject(ws.id, basename(folder) || folder, '', folder, tx);
        tx.update(threads)
          .set({ projectId: p.id })
          .where(and(eq(threads.workspace, folder), isNull(threads.projectId)))
          .run();
      }
    });
  }

  private insertWorkspace(name: string, tx: Pick<typeof this.orm, 'insert'> = this.orm): WorkspaceInfo {
    const w = { id: randomUUID(), name: clean(name, copy.system.projects.workspace), createdAt: Date.now() };
    tx.insert(workspaces).values(w).run();

    return w;
  }

  private insertProject(
    workspaceId: string,
    name: string,
    instructions: string,
    folderPath: string | null,
    tx: Pick<typeof this.orm, 'insert'> = this.orm,
    mode: ThreadMode = 'work'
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
    const out = [...new Set(extra.filter(Boolean).map((f) => resolve(f)))];
    const taken: [string, string][] = main ? [[main, realOf(main)]] : [];
    const off = [this.dataDir, ...this.privateDirs].map(realOf);
    for (const f of out) {
      if (!known.includes(f)) {
        if (!isAbsolute(f) || !isFolder(f)) {
          throw new Error(copy.system.projects.notFolder(f));
        }

        if (realOf(f) === resolve('/') || off.some((d) => within(realOf(f), d))) {
          throw new Error(copy.system.projects.cannotAdd(f));
        }
      }

      const real = realOf(f);
      const clash = taken.find(([, r]) => within(real, r) || within(r, real));
      if (clash) {
        throw new Error(copy.system.projects.overlap(basename(f), clash[0]));
      }

      taken.push([f, real]);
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
    const r = this.orm.select().from(projects).where(eq(projects.id, id)).get();

    return r ? toProject(r) : undefined;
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
    const n = this.orm
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(workspaces)
      .get()!.n;
    if (n <= 1) {
      throw new Error(copy.system.projects.keepOne);
    }

    const inside = this.tree().projects.filter((p) => p.workspaceId === id);
    // Check every project first, so a refusal cannot leave the workspace half deleted.
    for (const p of inside) {
      this.assertDeletable(p.id);
    }

    for (const p of inside) {
      this.deleteProject(p.id);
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
    instructions = '',
    folderPath: string | null = null,
    mode: ThreadMode = 'work',
    extraFolders: string[] = []
  ): ProjectInfo {
    if (!this.orm.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).get()) {
      throw new Error(copy.system.projects.noWorkspace);
    }

    if (mode === 'code' && !folderPath) {
      throw new Error(CODE_NEEDS_FOLDER);
    }

    const extra = this.checkFolders(folderPath || null, extraFolders);
    const p = this.insertProject(workspaceId, name, instructions, folderPath || null, this.orm, mode);
    if (!extra.length) {
      return p;
    }

    this.orm
      .update(projects)
      .set({ extraFolders: JSON.stringify(extra) })
      .where(eq(projects.id, p.id))
      .run();

    return { ...p, extraFolders: extra };
  }

  updateProject(id: string, patch: ProjectPatch) {
    const p = this.getProject(id);
    if (!p) {
      throw new Error(copy.system.projects.noProject);
    }

    if (p.mode === 'code' && patch.folderPath !== undefined && !patch.folderPath) {
      throw new Error(CODE_NEEDS_FOLDER);
    }

    const main = patch.folderPath !== undefined ? patch.folderPath || null : p.folderPath;
    const extra =
      patch.folderPath !== undefined || patch.extraFolders ? this.checkFolders(main, patch.extraFolders ?? p.extraFolders, p.extraFolders) : p.extraFolders;
    const next = {
      extraFolders: JSON.stringify(extra),
      name: patch.name !== undefined ? clean(patch.name, p.name) : p.name,
      instructions: patch.instructions ?? p.instructions,
      folderPath: main,
      workspaceId: patch.workspaceId ?? p.workspaceId,
      allowedCommands: patch.allowedCommands
        ? JSON.stringify([...new Set(patch.allowedCommands.map((c) => c.trim()).filter(Boolean))])
        : JSON.stringify(p.allowedCommands)
    };
    this.orm.update(projects).set(next).where(eq(projects.id, id)).run();
    if (next.workspaceId !== p.workspaceId) {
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
    const p = this.projectOf(threadId);
    const key = prefix.trim();
    if (p && key && !p.allowedCommands.includes(key)) {
      this.updateProject(p.id, { allowedCommands: [...p.allowedCommands, key] });
    }
  }

  allowedCommandsOf(threadId: string | undefined): string[] {
    return (threadId && this.projectOf(threadId)?.allowedCommands) || [];
  }

  projectOf(threadId: string): ProjectInfo | undefined {
    const taskId = ownerChatOf(this.orm, threadId);
    const r = this.orm.select({ projectId: threads.projectId }).from(threads).where(eq(threads.id, taskId)).get();

    return r?.projectId ? this.getProject(r.projectId) : undefined;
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

    const p = this.projectOf(threadId);
    const mode = this.orm.select({ mode: threads.mode }).from(threads).where(eq(threads.id, taskId)).get()?.mode;
    if (mode === 'code' && !p?.folderPath) {
      throw new Error(copy.system.projects.chatNeedsFolder);
    }

    const dir = p?.folderPath ?? (p ? join(this.dataDir, 'projects', p.id, 'files') : join(this.dataDir, 'scratch', taskId));
    if (p?.folderPath) {
      if (!existsSync(dir)) {
        throw new Error(copy.system.projects.folderGone(dir));
      }
    } else {
      mkdirSync(dir, { recursive: true });
    }

    return dir;
  }

  /** The added folders this chat can reach: those that exist, those that are missing, and whether it may only read them. */
  foldersOf(threadId: string): { folders: string[]; missing: string[]; readOnly: boolean } {
    const all = this.projectOf(threadId)?.extraFolders ?? [];

    // A worker edits its own copy of the main folder; writing to the user's other folders would break that isolation.
    return { folders: all.filter(isFolder), missing: all.filter((f) => !isFolder(f)), readOnly: !!this.worktreeOf(ownerChatOf(this.orm, threadId)) };
  }

  missingFolders(id: string): string[] {
    const p = this.getProject(id);

    return p ? [p.folderPath, ...p.extraFolders].filter((f): f is string => !!f && !isFolder(f)) : [];
  }

  instructionsOf(threadId: string): string {
    return this.projectOf(threadId)?.instructions.trim() ?? '';
  }

  forgetThread(threadId: string) {
    rmSync(join(this.dataDir, 'scratch', threadId), { recursive: true, force: true });
  }
}
