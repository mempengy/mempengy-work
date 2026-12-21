import type { Attachment } from '../shared/attachments'
import type { AgentEvent, AskAnswer, Decision } from '../shared/events'
import { splitQuotes } from '../shared/quotes'
import { pendingApproval, pendingAsk } from '../shared/transcript'
import { allowChatNetwork } from './agent/chat-network'
import { PLAN_NOTE } from './agent/plan-mode'
import type { AgentService } from './agent/service'
import type { AttachmentStore } from './attachments'
import type { ThreadStore } from './db'
import type { ChangeTracker } from './files'
import type { JobManager } from './jobs'
import type { ProjectStore } from './projects'
import type { SnapshotStore } from './snapshots'
import type { WorkerStore } from './workers'
import type { SessionStore } from './sessions'
import type { Settings } from './settings'
import { errorMessage } from '../shared/errors'
import { join } from 'node:path'
import type { TurnTrees } from './snapshots'
import type { TurnChanges } from '../shared/events'

export interface RunDeps {
  settings: Pick<Settings, 'activeModel' | 'helperFor' | 'permissionMode' | 'sandbox'>
  threads: Pick<ThreadStore, 'get' | 'setModel' | 'untitled' | 'sideChatTitlePending' | 'setGeneratedTitle' | 'setSideChatTitle' | 'resourceThreadId' | 'setTurnTrees' | 'turnOf' | 'latestUserItem'>
  sessions: Pick<SessionStore, 'emit' | 'user' | 'snapshot' | 'takeNext'>
  agent: Pick<AgentService, 'send' | 'resume' | 'answer' | 'compact' | 'stop' | 'latestCheckpointId' | 'title'>
  attachments: Pick<AttachmentStore, 'resolve' | 'content'>
  jobs: Pick<JobManager, 'takeFinished'>
  projects: Pick<ProjectStore, 'foldersOf' | 'rootOf' | 'instructionsOf' | 'allowCommand'>
  tracker: Pick<ChangeTracker, 'snapshot'>
  snapshots: Pick<SnapshotStore, 'track' | 'diff'>
  /** Background workers, for telling a chat what finished. Absent in tests. */
  workers?: Pick<WorkerStore, 'takeFinished'>
  /** A turn ended for good (not paused for approval): how, and the chat's last message. */
  onTurnEnd?: (threadId: string, outcome: 'done' | 'failed' | 'stopped', text: string) => void
}

const NO_MODEL = 'No model yet. Connect a provider in Settings.'

/**
 * Starts, continues and stops the agent's runs. Every event a run produces goes to the chat's session, which saves it and
 * shows it to the windows; when a run ends, the next waiting message is sent.
 */
export class RunCoordinator {
  /** Chats that already had a title written this session, so a long chat is not re-titled. */
  private titled = new Set<string>()
  /** The user message each chat's running turn started from, so the turn's end is saved with it. */
  private turns = new Map<string, number>()

  constructor(private d: RunDeps) {}

  /** A message from the user starts a run. */
  start(threadId: string, text: string, atts: Attachment[] = []) {
    const { settings, threads, sessions, agent, attachments, jobs } = this.d
    if (!settings.activeModel) return this.fail(threadId, NO_MODEL)
    const opts = this.optionsFor(threadId)
    if (!opts) return
    const model = opts.model
    const files = attachments.resolve(atts)
    const checkpointId = agent.latestCheckpointId(threadId)
    const emit = this.emitter(threadId)
    const previousModel = threads.get(threadId)?.model
    if (previousModel && previousModel !== model) {
      threads.setModel(threadId, model)
      emit({ type: 'model_change', from: previousModel, to: model })
    }
    const itemId = sessions.user(threadId, text, files, checkpointId)
    this.turns.set(threadId, itemId)
    // Name the thread from its first user message right away, without waiting for the reply (once per thread per session).
    const sideChatTitle = threads.sideChatTitlePending(threadId)
    if (!this.titled.has(threadId) && (!!threads.untitled(threadId) || sideChatTitle)) {
      this.titled.add(threadId)
      const prompt = splitQuotes(text).question || files[0]?.name || text
      void this.generateTitle(threadId, model, prompt, sideChatTitle, emit)
    }
    void attachments
      .content(text, files)
      .then((content) => {
        // Background jobs that ended since the agent last heard: told once, not shown in the transcript.
        const done = jobs.takeFinished(threadId)
        const notes: string[] = []
        if (threads.get(threadId)?.plan) notes.push(PLAN_NOTE)
        if (done.length) notes.push(`[Mempengy] Background jobs finished since your last turn: ${done.map((j) => `${j.id} "${j.name}" ${j.status}${j.exitCode !== null ? ` (exit ${j.exitCode})` : ''}`).join('; ')}. Read their output with bash_output if it matters.`)
        for (const w of this.d.workers?.takeFinished(threadId) ?? []) notes.push(`[Mempengy] Worker "${w.name}" ${w.status}. Review it with worker_status, then merge or discard it.`)
        if (!notes.length) return content
        const note = notes.join('\n')
        return typeof content === 'string' ? `${content}\n\n${note}` : [...content, { type: 'text', text: note }]
      })
      .then(async (content) => {
        // What the folder looks like before the agent touches it, so this turn's changes can be shown and undone.
        const track = (folder: string) => this.d.snapshots.track(folder).catch(() => null)
        const start = await track(opts.workspace)
        const folders: Record<string, TurnTrees> = {}
        for (const dir of opts.readOnlyFolders ? [] : opts.folders) {
          const tree = await track(dir)
          if (tree) folders[dir] = { start: tree, end: null }
        }
        if (start || Object.keys(folders).length) threads.setTurnTrees(itemId, { start, root: opts.workspace, ...(Object.keys(folders).length ? { folders } : {}) })
        return content
      })
      .then((content) => agent.send({ ...opts, model }, content, emit))
  }

  private async generateTitle(threadId: string, model: string, prompt: string, sideChatTitle: boolean, emit: (ev: AgentEvent) => void) {
    try {
      const { settings, threads, agent } = this.d
      const quick = settings.helperFor('quick')
      let t = await agent.title(quick || model, prompt)
      if (!t && quick && quick !== model) t = await agent.title(model, prompt)
      const updated = t && (sideChatTitle ? threads.setSideChatTitle(threadId, t) : threads.setGeneratedTitle(threadId, t))
      if (updated && t) emit({ type: 'title', title: t })
    } catch {
      /* title generation is best-effort; never disrupt the run */
    }
  }

  /** The user decided on a tool call the run was waiting on. */
  resume(threadId: string, decisions: Decision[]) {
    const opts = this.optionsFor(threadId)
    if (!opts) return
    const emit = this.emitter(threadId)
    if (decisions.some((d) => d.type === 'edit' && d.scope === 'chat')) allowChatNetwork(threadId)
    for (const d of decisions) if (d.type === 'approve' && d.alwaysAllow) this.d.projects.allowCommand(threadId, d.alwaysAllow)
    emit({ type: 'decision', decisions })
    void this.d.agent.resume(opts, decisions, emit)
  }

  /** The user answered the agent's questions (null: skipped). */
  answer(threadId: string, callId: string, answers: AskAnswer[] | null) {
    const opts = this.optionsFor(threadId)
    if (!opts) return
    const emit = this.emitter(threadId)
    emit({ type: 'answered', callId, answers })
    void this.d.agent.answer(opts, answers, emit)
  }

  /** A run waiting on the user is paused, so it is let go first (the approval rejected, the question skipped), then stopped. */
  stop(threadId: string) {
    const st = this.d.sessions.snapshot(threadId).state
    if (st.status === 'approval') {
      const asking = pendingAsk(st)
      if (asking) this.answer(threadId, asking.callId, null)
      const pending = pendingApproval(st)
      if (pending) this.resume(threadId, pending.requests.map(() => ({ type: 'reject' as const, message: 'Stopped by the user.' })))
    }
    this.d.agent.stop(threadId)
  }

  /** Summarize the chat's earlier messages now. */
  compact(threadId: string) {
    if (!this.d.settings.activeModel) return this.fail(threadId, NO_MODEL)
    const opts = this.optionsFor(threadId)
    if (opts) void this.d.agent.compact(opts, this.emitter(threadId))
  }

  /** The user lifted the pause on the waiting messages: send the next one. */
  resumeQueue(threadId: string) {
    this.drain(threadId, true)
  }

  /** Where the chat works and what its project tells the agent. Fails the run with a plain message if the folder is gone. */
  private optionsFor(threadId: string) {
    const { projects, settings } = this.d
    try {
      const row = this.d.threads.get(threadId)
      const mode = row?.mode ?? 'work'
      const added = projects.foldersOf(threadId)
      return { threadId, workspace: projects.rootOf(threadId), folders: added.folders, readOnlyFolders: added.readOnly, missingFolders: added.missing, instructions: projects.instructionsOf(threadId), model: settings.activeModel, permission: row?.permission ?? settings.permissionMode, sandbox: settings.sandbox, mode }
    } catch (err) {
      this.fail(threadId, errorMessage(err))
      return null
    }
  }

  /** What the chat last said (or the error that ended it), for a worker's report. */
  private lastText(threadId: string, ev: AgentEvent): string {
    if (ev.type === 'error') return ev.message
    const blocks = this.d.sessions.snapshot(threadId).state.blocks
    for (let i = blocks.length - 1; i >= 0 && blocks[i].kind !== 'user'; i--) {
      const b = blocks[i]
      if (b.kind === 'text' && b.text.trim()) return b.text
    }
    return ''
  }

  private emitter(threadId: string) {
    return (ev: AgentEvent) => {
      if (ev.type === 'tool_start' && (ev.call.name === 'write_file' || ev.call.name === 'edit_file')) this.snapshotFile(threadId, (ev.call.args as { file_path?: unknown })?.file_path)
      this.d.sessions.emit(threadId, ev)
      if (this.d.onTurnEnd && ((ev.type === 'run_end' && ev.reason !== 'interrupted') || ev.type === 'error')) this.d.onTurnEnd(threadId, ev.type === 'error' ? 'failed' : ev.reason === 'stopped' ? 'stopped' : 'done', this.lastText(threadId, ev))
      if (ev.type === 'run_end' || ev.type === 'error') void this.endTurn(threadId, ev).finally(() => this.drain(threadId))
    }
  }

  /**
   * The run ended: save what the folder looks like now with the message that started the turn, and show what the turn changed.
   * This comes before the next waiting message is sent, so the summary stays with its own turn. A run that stops to ask the user
   * is not the end of the turn.
   */
  private async endTurn(threadId: string, ev: AgentEvent) {
    if (ev.type === 'run_end' && ev.reason === 'interrupted') return
    try {
      const live = this.turns.get(threadId)
      const itemId = live ?? (ev.type === 'run_end' ? this.d.threads.latestUserItem(threadId) : null)
      if (itemId == null) return
      const trees = this.d.threads.turnOf(itemId)
      if (!trees || (!live && trees.end)) return // gone (rewound), or an earlier turn that already ended
      this.turns.delete(threadId)
      const root = trees.root ?? this.d.projects.rootOf(threadId)
      const end = await this.d.snapshots.track(root)
      const ends: Record<string, TurnTrees> = {}
      for (const [dir, t] of Object.entries(trees.folders ?? {})) {
        const tree = await this.d.snapshots.track(dir).catch(() => null)
        if (tree) ends[dir] = { start: t.start, end: tree }
      }
      if (end || Object.keys(ends).length) this.d.threads.setTurnTrees(itemId, { ...(end ? { end } : {}), ...(Object.keys(ends).length ? { folders: ends } : {}) })
      const changes: TurnChanges = { files: [], additions: 0, deletions: 0, truncated: false, start: trees.start ?? '', end: end ?? '' }
      const collect = async (folder: string, from: string | null, to: string | null, added: boolean) => {
        if (!from || !to || from === to) return
        const d = await this.d.snapshots.diff(folder, from, to)
        changes.files.push(...(added ? d.files.map((f) => ({ ...f, path: join(folder, f.path), start: from, end: to })) : d.files))
        changes.additions += d.additions
        changes.deletions += d.deletions
        changes.truncated ||= d.truncated
      }
      await collect(root, trees.start, end, false)
      for (const [dir, t] of Object.entries(ends)) await collect(dir, t.start, t.end, true)
      if (changes.files.length) this.d.sessions.emit(threadId, { type: 'turn_changes', changes })
    } catch {
      /* the folder or the chat is gone: there is nothing to show */
    }
  }

  /** The file as it was before the agent first changed it, so the Files tab can show what changed. */
  private snapshotFile(threadId: string, path: unknown) {
    if (typeof path !== 'string') return
    try {
      this.d.tracker.snapshot(this.d.threads.resourceThreadId(threadId), this.d.projects.rootOf(threadId), path, this.d.projects.foldersOf(threadId).folders)
    } catch {
      /* the folder is gone: the run is about to fail with a plain message */
    }
  }

  private fail(threadId: string, message: string) {
    this.emitter(threadId)({ type: 'error', message })
  }

  /** The run ended: send the next waiting message, unless a stop or error paused the queue. */
  private drain(threadId: string, resumed = false) {
    const next = this.d.sessions.takeNext(threadId, resumed)
    if (next) this.start(threadId, next.text, next.attachments)
  }
}
