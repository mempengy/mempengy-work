import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { ProjectInfo, ProjectPatch, WorkspaceInfo, WorkspaceTree } from '../shared/ipc'
import { migrate, type Migration } from './migrations'

const toProject = (r: any): ProjectInfo => ({ id: r.id, workspaceId: r.workspace_id, name: r.name, instructions: r.instructions ?? '', folderPath: r.folder_path ?? null, createdAt: r.created_at })
const clean = (n: string, fallback: string) => n.trim().slice(0, 80) || fallback

/** Step 1 is safe on databases made before versioning. */
const PROJECT_MIGRATIONS: Migration[] = [
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        name TEXT NOT NULL, instructions TEXT NOT NULL DEFAULT '', folder_path TEXT, created_at INTEGER NOT NULL
      );
    `)
  }
]

/**
 * Workspaces hold projects; projects hold chats. A project needs no folder: its files live in app storage unless the
 * user links one. A chat outside any project gets a scratch directory of its own.
 */
export class ProjectStore {
  constructor(private db: DatabaseSync, private dataDir: string) {
    migrate(db, 'projects', PROJECT_MIGRATIONS)
    this.migrate()
    this.backfillWorkspaceIds()
  }

  /** Every chat belongs to a workspace: project chats follow their project, the rest go to the first one. */
  private backfillWorkspaceIds() {
    this.db
      .prepare('UPDATE threads SET workspace_id = (SELECT workspace_id FROM projects WHERE projects.id = threads.project_id) WHERE workspace_id IS NULL AND project_id IS NOT NULL')
      .run()
    this.db
      .prepare('UPDATE threads SET workspace_id = (SELECT id FROM workspaces ORDER BY created_at, rowid LIMIT 1) WHERE workspace_id IS NULL')
      .run()
  }

  /** First run: a Personal workspace, and one project per folder that existing chats were using. */
  private migrate() {
    const any = this.db.prepare('SELECT id FROM workspaces LIMIT 1').get()
    if (any) return
    this.db.exec('BEGIN')
    try {
      const ws = this.insertWorkspace('Personal')
      const rows = this.db.prepare("SELECT DISTINCT workspace FROM threads WHERE workspace IS NOT NULL AND workspace != '' AND project_id IS NULL").all() as { workspace: string }[]
      for (const r of rows) {
        const p = this.insertProject(ws.id, basename(r.workspace) || r.workspace, '', r.workspace)
        this.db.prepare('UPDATE threads SET project_id = ? WHERE workspace = ? AND project_id IS NULL').run(p.id, r.workspace)
      }
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  private insertWorkspace(name: string): WorkspaceInfo {
    const w = { id: randomUUID(), name: clean(name, 'Workspace'), createdAt: Date.now() }
    this.db.prepare('INSERT INTO workspaces (id, name, created_at) VALUES (?,?,?)').run(w.id, w.name, w.createdAt)
    return w
  }
  private insertProject(workspaceId: string, name: string, instructions: string, folderPath: string | null): ProjectInfo {
    const id = randomUUID()
    const now = Date.now()
    this.db.prepare('INSERT INTO projects (id, workspace_id, name, instructions, folder_path, created_at) VALUES (?,?,?,?,?,?)').run(id, workspaceId, clean(name, 'Project'), instructions, folderPath, now)
    return this.getProject(id)!
  }

  tree(): WorkspaceTree {
    const workspaces = (this.db.prepare('SELECT id, name, created_at AS createdAt FROM workspaces ORDER BY created_at, rowid').all() as unknown as WorkspaceInfo[])
    const projects = (this.db.prepare('SELECT * FROM projects ORDER BY created_at, rowid').all() as any[]).map(toProject)
    return { workspaces, projects }
  }

  getProject(id: string): ProjectInfo | undefined {
    const r = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
    return r ? toProject(r) : undefined
  }

  createWorkspace(name: string) {
    this.insertWorkspace(name)
  }
  renameWorkspace(id: string, name: string) {
    this.db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(clean(name, 'Workspace'), id)
  }
  /** Deleting a workspace deletes its projects (and their app-storage files); their chats stay, outside any project, now in the first workspace. The last workspace cannot go. */
  deleteWorkspace(id: string) {
    const n = (this.db.prepare('SELECT COUNT(*) AS n FROM workspaces').get() as { n: number }).n
    if (n <= 1) throw new Error('Keep at least one workspace.')
    for (const p of this.tree().projects.filter((p) => p.workspaceId === id)) this.deleteProject(p.id)
    this.db
      .prepare('UPDATE threads SET workspace_id = (SELECT id FROM workspaces WHERE id != ? ORDER BY created_at, rowid LIMIT 1) WHERE workspace_id = ?')
      .run(id, id)
    this.db.prepare('DELETE FROM workspaces WHERE id = ?').run(id)
  }

  createProject(workspaceId: string, name: string, instructions = '', folderPath: string | null = null): ProjectInfo {
    if (!this.db.prepare('SELECT 1 FROM workspaces WHERE id = ?').get(workspaceId)) throw new Error('No such workspace.')
    return this.insertProject(workspaceId, name, instructions, folderPath || null)
  }

  updateProject(id: string, patch: ProjectPatch) {
    const p = this.getProject(id)
    if (!p) throw new Error('No such project.')
    const next = {
      name: patch.name !== undefined ? clean(patch.name, p.name) : p.name,
      instructions: patch.instructions ?? p.instructions,
      folder: patch.folderPath !== undefined ? patch.folderPath || null : p.folderPath,
      ws: patch.workspaceId ?? p.workspaceId
    }
    this.db.prepare('UPDATE projects SET name = ?, instructions = ?, folder_path = ?, workspace_id = ? WHERE id = ?').run(next.name, next.instructions, next.folder, next.ws, id)
    if (next.ws !== p.workspaceId) this.db.prepare('UPDATE threads SET workspace_id = ? WHERE project_id = ?').run(next.ws, id)
  }

  /** Its chats stay, outside any project. Files in app storage go with it; a linked folder is never touched. */
  deleteProject(id: string) {
    this.db.prepare('UPDATE threads SET project_id = NULL WHERE project_id = ?').run(id)
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id)
    rmSync(join(this.dataDir, 'projects', id), { recursive: true, force: true })
  }

  projectOf(threadId: string): ProjectInfo | undefined {
    const taskId = this.resourceThreadId(threadId)
    const r = this.db.prepare('SELECT project_id FROM threads WHERE id = ?').get(taskId) as { project_id: string | null } | undefined
    return r?.project_id ? this.getProject(r.project_id) : undefined
  }

  /** Side chats execute separately, but use the owning chat's files and project. */
  private resourceThreadId(threadId: string): string {
    let current = threadId
    const seen = new Set<string>()
    while (!seen.has(current)) {
      seen.add(current)
      const row = this.db.prepare(`
        SELECT t.parent_thread_id AS parentId
        FROM side_chats s JOIN threads t ON t.id = s.thread_id
        WHERE s.thread_id = ?
      `).get(current) as { parentId: string | null } | undefined
      if (!row?.parentId) break
      current = row.parentId
    }
    return current
  }

  /** Where this chat's agent works: the project's linked folder, else the project's storage, else the chat's own scratch directory. */
  rootOf(threadId: string): string {
    const taskId = this.resourceThreadId(threadId)
    const p = this.projectOf(threadId)
    const dir = p?.folderPath ?? (p ? join(this.dataDir, 'projects', p.id, 'files') : join(this.dataDir, 'scratch', taskId))
    if (p?.folderPath) {
      if (!existsSync(dir)) throw new Error(`The folder ${dir} no longer exists. Link another folder in the project's settings.`)
    } else mkdirSync(dir, { recursive: true })
    return dir
  }

  instructionsOf(threadId: string): string {
    return this.projectOf(threadId)?.instructions.trim() ?? ''
  }

  forgetThread(threadId: string) {
    rmSync(join(this.dataDir, 'scratch', threadId), { recursive: true, force: true })
  }
}
