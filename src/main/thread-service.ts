import type { Attachment } from '../shared/attachments'
import type { RewindPreview, SideChatSource, ThreadRow } from '../shared/ipc'
import type { AgentService } from './agent/service'
import type { ArtifactStore } from './artifacts'
import type { CommentStore } from './comments'
import type { ThreadStore } from './db'
import type { ChangeTracker } from './files'
import type { JobManager } from './jobs'
import type { ProjectStore } from './projects'
import type { SessionStore } from './sessions'
import type { SnapshotStore } from './snapshots'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { turnsByFolder } from './snapshots'

export interface ThreadDeps {
  threads: Pick<ThreadStore, 'get' | 'userRow' | 'truncateFromItem' | 'clone' | 'delete' | 'markSideChat' | 'sideChats' | 'turnsFrom'> & Partial<Pick<ThreadStore, 'trailingCompactionCut'>>
  sessions: Pick<SessionStore, 'rewound' | 'drop'>
  agent: Pick<AgentService, 'stop' | 'forget' | 'rewindTo' | 'forkThread'> & Partial<Pick<AgentService, 'checkpointBeforeCompact'>>
  jobs: Pick<JobManager, 'killThread'>
  tracker: Pick<ChangeTracker, 'forget'>
  projects: Pick<ProjectStore, 'forgetThread' | 'rootOf'>
  snapshots: Pick<SnapshotStore, 'preview' | 'revert'>
  artifacts: Pick<ArtifactStore, 'copyThread'>
  comments: Pick<CommentStore, 'copyThread'>
  /** Closes the chat's browser tabs. The browser may not exist yet. */
  closeBrowserTabs: (threadId: string) => void
  /** Removes shown pictures and pages no chat refers to any more. */
  pruneShown?: () => void
  /** The chats of the huddle members this chat has had, removed ones too: their work logs go with it. */
  huddleChats?: (threadId: string) => string[]
  /** The chats of the background workers this chat started. They go with it. */
  workerChats?: (threadId: string) => string[]
  /** The chat is being removed: clean up anything outside the database that belongs to it (a worker's worktree). */
  onDelete?: (threadId: string) => Promise<void>
}

/** What a user message's position in a chat turns into: where to cut the saved transcript, and the agent state to cut it at. */
interface Cut {
  row?: { id: number; text: string; attachments?: Attachment[] }
  beforeItemId?: number
  upToCheckpointId?: string | null
}

/** What to say when a message cannot be used as a starting point. */
interface Wording {
  missing: string
  noCheckpoint: string
}

/** Creating, rewinding, forking and deleting chats: the steps that touch the transcript, the agent's saved state and everything that belongs to the chat. */
export class ThreadService {
  constructor(private d: ThreadDeps) {}

  /** Removes a chat, its side chats, and everything that belonged to them. */
  async delete(id: string) {
    for (const { thread } of this.d.threads.sideChats(id)) await this.delete(thread.id)
    for (const child of this.d.workerChats?.(id) ?? []) await this.delete(child)
    // Members' chats are kept out of lists only by their huddle records, which go with this chat: delete them while those still say what they are.
    for (const member of this.d.huddleChats?.(id) ?? []) await this.delete(member)
    await this.d.onDelete?.(id).catch(() => undefined)
    const { agent, jobs, tracker, projects, sessions, threads } = this.d
    agent.stop(id)
    jobs.killThread(id)
    await agent.forget(id)
    tracker.forget(id)
    projects.forgetThread(id)
    this.d.closeBrowserTabs(id)
    sessions.drop(id)
    threads.delete(id)
    this.d.pruneShown?.()
  }

  /** The files a rewind to this message would put back: only those the chat changed from there on. */
  async rewindPreview(id: string, userIndex: number): Promise<RewindPreview> {
    const turns = this.d.threads.turnsFrom(id, userIndex)
    if (!turns[0]?.start && !Object.keys(turns[0]?.folders ?? {}).length) return { recorded: false, files: [] }
    const main = this.d.projects.rootOf(id)
    const files: RewindPreview['files'] = []
    const skipped: string[] = []
    for (const [folder, list] of turnsByFolder(main, turns)) {
      if (folder !== main && !existsSync(folder)) {
        skipped.push(folder)
        continue
      }
      for (const f of await this.d.snapshots.preview(folder, list)) files.push({ path: folder === main ? f.path : join(folder, f.path), status: f.status })
    }
    return { recorded: true, files, ...(skipped.length ? { skipped } : {}) }
  }

  /** Puts back, folder by folder, what the chat changed from this message on. A folder that no longer exists is left out. */
  private async restoreFiles(id: string, userIndex: number) {
    const main = this.d.projects.rootOf(id)
    for (const [folder, list] of turnsByFolder(main, this.d.threads.turnsFrom(id, userIndex))) {
      if (folder === main || existsSync(folder)) await this.d.snapshots.revert(folder, list)
    }
  }

  /** Goes back to just before the given user message, which is returned for editing. With `restoreFiles`, the files the chat changed since are put back too. */
  async rewind(id: string, userIndex: number, restoreFiles = false): Promise<{ text: string; attachments?: Attachment[] }> {
    const { agent, threads, sessions } = this.d
    agent.stop(id)
    const cut = this.cutAt(id, userIndex, { missing: 'Message not found.', noCheckpoint: 'This older message does not have a saved checkpoint to rewind to.' })
    const row = cut.row!
    // Files first: if they cannot be put back, nothing else has changed yet.
    if (restoreFiles) await this.restoreFiles(id, userIndex)
    await agent.rewindTo(id, cut.upToCheckpointId ?? null)
    threads.truncateFromItem(id, row.id)
    sessions.rewound(id)
    return { text: row.text, attachments: row.attachments }
  }

  /** A copy of the chat: all of it, or up to just before the given user message. */
  async fork(id: string, userIndex?: number): Promise<ThreadRow> {
    const cut: Cut = userIndex === undefined ? (this.d.threads.trailingCompactionCut?.(id) ?? {}) : this.cutAt(id, userIndex, { missing: 'Message not found.', noCheckpoint: 'This older message does not have a saved checkpoint to fork from.' })
    const upToCheckpointId = cut.beforeItemId !== undefined && cut.upToCheckpointId === undefined && this.d.agent.checkpointBeforeCompact ? await this.d.agent.checkpointBeforeCompact(id) : cut.upToCheckpointId
    const forked = this.d.threads.clone(id, cut.beforeItemId)
    try {
      await this.d.agent.forkThread(id, forked.id, upToCheckpointId)
      const docMap = this.d.artifacts.copyThread(id, forked.id)
      this.d.comments.copyThread(id, forked.id, docMap)
    } catch (err) {
      this.d.threads.delete(forked.id)
      throw err
    }
    return forked
  }

  /** A chat on the side, started from a point in this one, that shares its documents but not its future. */
  async createSideChat(id: string, userIndex: number | undefined, source: SideChatSource): Promise<ThreadRow> {
    const clean = {
      type: source.type,
      label: source.label.replace(/\s+/g, ' ').trim().slice(0, 180) || 'Conversation',
      quote: source.quote.trim().slice(0, 2000)
    }
    if (!['chat', 'doc', 'general'].includes(clean.type)) throw new Error('Invalid side chat source.')
    const cut = userIndex === undefined ? {} : this.cutAt(id, userIndex, { missing: 'The selected conversation point is no longer available.', noCheckpoint: 'This point does not have a saved checkpoint to start a side chat from.' })
    if (!this.d.threads.get(id)) throw new Error('Conversation not found.')
    const forked = this.d.threads.clone(id, cut.beforeItemId, `Side chat · ${clean.label.slice(0, 42)}`, false)
    try {
      await this.d.agent.forkThread(id, forked.id, cut.upToCheckpointId)
      this.d.threads.markSideChat(forked.id, clean)
    } catch (err) {
      await this.d.agent.forget(forked.id)
      this.d.threads.delete(forked.id)
      throw err
    }
    return forked
  }

  /** The 0-based user message, as a place to cut the transcript and the saved agent state. The first message has no checkpoint: cutting there empties the chat. */
  private cutAt(id: string, userIndex: number, say: Wording): Cut {
    const row = this.d.threads.userRow(id, userIndex)
    if (!row) throw new Error(say.missing)
    if (userIndex > 0 && row.checkpointId === undefined) throw new Error(say.noCheckpoint)
    return { row, beforeItemId: row.id, upToCheckpointId: userIndex === 0 ? null : (row.checkpointId ?? null) }
  }
}
