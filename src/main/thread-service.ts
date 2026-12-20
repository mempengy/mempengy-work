import type { Attachment } from '../shared/attachments'
import type { SideChatSource, ThreadRow } from '../shared/ipc'
import type { AgentService } from './agent/service'
import type { ArtifactStore } from './artifacts'
import type { CommentStore } from './comments'
import type { ThreadStore } from './db'
import type { ChangeTracker } from './files'
import type { JobManager } from './jobs'
import type { ProjectStore } from './projects'
import type { SessionStore } from './sessions'

export interface ThreadDeps {
  threads: Pick<ThreadStore, 'get' | 'userRow' | 'truncateFromItem' | 'clone' | 'delete' | 'markSideChat' | 'sideChats'>
  sessions: Pick<SessionStore, 'rewound' | 'drop'>
  agent: Pick<AgentService, 'stop' | 'forget' | 'rewindTo' | 'forkThread'>
  jobs: Pick<JobManager, 'killThread'>
  tracker: Pick<ChangeTracker, 'forget'>
  projects: Pick<ProjectStore, 'forgetThread'>
  artifacts: Pick<ArtifactStore, 'copyThread'>
  comments: Pick<CommentStore, 'copyThread'>
  /** Closes the chat's browser tabs. The browser may not exist yet. */
  closeBrowserTabs: (threadId: string) => void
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
    const { agent, jobs, tracker, projects, sessions, threads } = this.d
    agent.stop(id)
    jobs.killThread(id)
    await agent.forget(id)
    tracker.forget(id)
    projects.forgetThread(id)
    this.d.closeBrowserTabs(id)
    sessions.drop(id)
    threads.delete(id)
  }

  /** Goes back to just before the given user message, which is returned for editing. */
  async rewind(id: string, userIndex: number): Promise<{ text: string; attachments?: Attachment[] }> {
    const { agent, threads, sessions } = this.d
    agent.stop(id)
    const cut = this.cutAt(id, userIndex, { missing: 'Message not found.', noCheckpoint: 'This older message does not have a saved checkpoint to rewind to.' })
    const row = cut.row!
    await agent.rewindTo(id, cut.upToCheckpointId ?? null)
    threads.truncateFromItem(id, row.id)
    sessions.rewound(id)
    return { text: row.text, attachments: row.attachments }
  }

  /** A copy of the chat: all of it, or up to just before the given user message. */
  async fork(id: string, userIndex?: number): Promise<ThreadRow> {
    const cut = userIndex === undefined ? {} : this.cutAt(id, userIndex, { missing: 'Message not found.', noCheckpoint: 'This older message does not have a saved checkpoint to fork from.' })
    const forked = this.d.threads.clone(id, cut.beforeItemId)
    try {
      await this.d.agent.forkThread(id, forked.id, cut.upToCheckpointId)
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
