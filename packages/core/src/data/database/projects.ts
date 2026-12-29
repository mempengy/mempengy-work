// Workspaces and projects, in the database.
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { Selectable, Transaction } from 'kysely';
import type { ThreadMode } from '@mempengy/shared/events';
import type { ProjectInfo, WorkspaceInfo, WorkspaceTree } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import { ownerChatOf } from './chat-owner';
import type { AppDatabase, AppDb, ProjectsTable, WorkspacesTable } from '../../domains';
import { MAX_INSTRUCTIONS } from '../../instructions';
import type { ChatPlace, NewProject, ProjectChanges, ProjectData } from '../types';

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
  remoteUrl: row.remote_url ?? null,
  extraFolders: parseList(row.extra_folders),
  mode: row.mode,
  allowedCommands: parseList(row.allowed_commands),
  createdAt: row.created_at
});

const clean = (name: string, fallback: string) => name.trim().slice(0, 80) || fallback;

function assertFits(instructions: string | undefined) {
  if (instructions !== undefined && instructions.length > MAX_INSTRUCTIONS) {
    throw new Error(copy.system.instructions.limit(MAX_INSTRUCTIONS.toLocaleString()));
  }
}

export class DatabaseProjects implements ProjectData {
  constructor(private readonly db: AppDb) {}

  /** First run: a Personal workspace, and one project per folder that existing chats were using. Then every chat gets a workspace. */
  async seed(): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      await this.seedFirstRun(tx);
      await this.backfillWorkspaceIds(tx);
    });
  }

  /** Every chat belongs to a workspace: project chats follow their project, the rest go to the first one. */
  private async backfillWorkspaceIds(tx: DbLike): Promise<void> {
    const firstWs = await tx.selectFrom('workspaces').select('id').orderBy('created_at', 'asc').limit(1).executeTakeFirst();
    if (!firstWs) {
      return;
    }

    const withProject = await tx
      .selectFrom('threads')
      .select(['id', 'project_id'])
      .where('workspace_id', 'is', null)
      .where('project_id', 'is not', null)
      .execute();

    for (const row of withProject) {
      const proj = await tx.selectFrom('projects').select('workspace_id').where('id', '=', row.project_id!).executeTakeFirst();
      if (proj) {
        await tx.updateTable('threads').set({ workspace_id: proj.workspace_id }).where('id', '=', row.id).execute();
      }
    }

    await tx.updateTable('threads').set({ workspace_id: firstWs.id }).where('workspace_id', 'is', null).execute();
  }

  /** First run: a Personal workspace, and one project per folder that existing chats were using. */
  private async seedFirstRun(tx: Transaction<AppDatabase>): Promise<void> {
    const existing = await tx.selectFrom('workspaces').select('id').limit(1).executeTakeFirst();
    if (existing) {
      return;
    }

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

  async tree(): Promise<WorkspaceTree> {
    const workspaces = await this.db.selectFrom('workspaces').selectAll().orderBy('created_at', 'asc').execute();
    const projects = await this.db.selectFrom('projects').selectAll().orderBy('created_at', 'asc').execute();

    return { workspaces: workspaces.map(toWorkspace), projects: projects.map(toProject) };
  }

  async get(id: string): Promise<ProjectInfo | null> {
    return this.find(id, this.db);
  }

  private async find(id: string, executor: DbLike): Promise<ProjectInfo | null> {
    const row = await executor.selectFrom('projects').selectAll().where('id', '=', id).executeTakeFirst();

    return row ? toProject(row) : null;
  }

  createWorkspace(name: string): Promise<WorkspaceInfo> {
    return this.insertWorkspace(name);
  }

  async renameWorkspace(id: string, name: string): Promise<void> {
    const result = await this.db
      .updateTable('workspaces')
      .set({ name: clean(name, copy.system.projects.workspace) })
      .where('id', '=', id)
      .executeTakeFirst();
    if (!result.numUpdatedRows) {
      throw new Error(copy.system.projects.noWorkspace);
    }
  }

  private async assertWorkspace(id: string, executor: DbLike): Promise<void> {
    const workspace = await executor.selectFrom('workspaces').select('id').where('id', '=', id).executeTakeFirst();
    if (!workspace) {
      throw new Error(copy.system.projects.noWorkspace);
    }
  }

  private async assertDeletable(id: string, executor: DbLike): Promise<void> {
    const row = await executor
      .selectFrom('threads')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('project_id', '=', id)
      .executeTakeFirst();
    const chats = Number(row?.n ?? 0);
    const project = chats ? await this.find(id, executor) : null;
    if (project?.mode === 'code') {
      throw new Error(copy.system.projects.hasCodeChats(chats));
    }
  }

  /** The workspace and its projects go, their chats move to the oldest workspace left. Returns the IDs of the projects removed. */
  deleteWorkspace(id: string): Promise<string[]> {
    return this.db.transaction().execute(async (tx) => {
      const countRow = await tx
        .selectFrom('workspaces')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .executeTakeFirst();
      if (Number(countRow?.n ?? 0) <= 1) {
        throw new Error(copy.system.projects.keepOne);
      }

      const rows = await tx.selectFrom('projects').select('id').where('workspace_id', '=', id).orderBy('created_at', 'asc').execute();
      const inside = rows.map((row) => row.id);
      for (const projectId of inside) {
        await this.assertDeletable(projectId, tx);
      }

      for (const projectId of inside) {
        await this.removeProject(projectId, tx);
      }

      const fallback = await tx.selectFrom('workspaces').select('id').where('id', '!=', id).orderBy('created_at', 'asc').limit(1).executeTakeFirst();
      if (fallback) {
        await tx.updateTable('threads').set({ workspace_id: fallback.id }).where('workspace_id', '=', id).execute();
      }

      await tx.deleteFrom('workspaces').where('id', '=', id).execute();

      return inside;
    });
  }

  createProject({ extraFolders, remoteUrl = null, ...project }: NewProject): Promise<ProjectInfo> {
    return this.db.transaction().execute(async (tx) => {
      await this.assertWorkspace(project.workspaceId, tx);
      const created = await this.insertProject(project, tx);
      if (!extraFolders.length && !remoteUrl) {
        return created;
      }

      await tx
        .updateTable('projects')
        .set({ extra_folders: JSON.stringify(extraFolders), remote_url: remoteUrl })
        .where('id', '=', created.id)
        .execute();

      return { ...created, extraFolders, remoteUrl };
    });
  }

  async recordRemoteUrl(projectId: string, remoteUrl: string): Promise<void> {
    await this.db.updateTable('projects').set({ remote_url: remoteUrl }).where('id', '=', projectId).where('remote_url', 'is', null).execute();
  }

  async updateProject(id: string, changes: ProjectChanges): Promise<void> {
    assertFits(changes.instructions);
    await this.db.transaction().execute(async (tx) => {
      const project = await this.find(id, tx);
      if (!project) {
        throw new Error(copy.system.projects.noProject);
      }

      const workspaceId = changes.workspaceId ?? project.workspaceId;
      if (workspaceId !== project.workspaceId) {
        await this.assertWorkspace(workspaceId, tx);
      }

      await tx
        .updateTable('projects')
        .set({
          name: changes.name !== undefined ? clean(changes.name, project.name) : project.name,
          instructions: changes.instructions ?? project.instructions,
          folder_path: changes.folderPath !== undefined ? changes.folderPath : project.folderPath,
          remote_url: changes.remoteUrl !== undefined ? changes.remoteUrl : project.remoteUrl,
          extra_folders: JSON.stringify(changes.extraFolders ?? project.extraFolders),
          workspace_id: workspaceId,
          allowed_commands: JSON.stringify(
            changes.allowedCommands ? [...new Set(changes.allowedCommands.map((command) => command.trim()).filter(Boolean))] : project.allowedCommands
          )
        })
        .where('id', '=', id)
        .execute();
      if (workspaceId !== project.workspaceId) {
        await tx.updateTable('threads').set({ workspace_id: workspaceId }).where('project_id', '=', id).execute();
      }
    });
  }

  private async removeProject(id: string, tx: DbLike): Promise<void> {
    await tx.updateTable('threads').set({ project_id: null }).where('project_id', '=', id).execute();
    await tx.deleteFrom('projects').where('id', '=', id).execute();
  }

  async deleteProject(id: string): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      await this.assertDeletable(id, tx);
      await this.removeProject(id, tx);
    });
  }

  async allowCommand(threadId: string, prefix: string): Promise<void> {
    const { project } = await this.placeOf(threadId);
    const command = prefix.trim();
    if (!project || !command) {
      return;
    }

    await this.db.transaction().execute(async (tx) => {
      const current = await this.find(project.id, tx);
      if (current && !current.allowedCommands.includes(command)) {
        await tx
          .updateTable('projects')
          .set({ allowed_commands: JSON.stringify([...current.allowedCommands, command]) })
          .where('id', '=', project.id)
          .execute();
      }
    });
  }

  async placeOf(threadId: string): Promise<ChatPlace> {
    const taskId = await ownerChatOf(this.db, threadId);
    const chat = await this.db.selectFrom('threads').select(['mode', 'owner_id', 'workspace_id', 'project_id']).where('id', '=', taskId).executeTakeFirst();
    const project = chat?.project_id ? await this.find(chat.project_id, this.db) : null;

    return { taskId, chat: chat ? { mode: chat.mode, ownerId: chat.owner_id, workspaceId: chat.workspace_id } : null, project };
  }
}
