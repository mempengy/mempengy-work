import type { Attachment } from '../shared/attachments'
import type { AgentEvent } from '../shared/events'
import { foldItem, type ChatDelta, type ChatSnapshot, type LiveChat, type SessionItem } from '../shared/session'
import { fromItems, type TState } from '../shared/transcript'
import type { ThreadStore } from './db'

/** Somewhere to send deltas: a window. Kept abstract so sessions can be tested without Electron. */
export interface Sink {
  send(delta: ChatDelta): void
  alive(): boolean
}

/** Not saved: they describe the moment, and a chat rebuilt from its log goes without them. */
const NOT_SAVED = new Set<AgentEvent['type']>(['artifact_draft', 'usage', 'compacting', 'summary_token', 'title'])
/** Not part of the transcript at all: shown once to whoever is looking. */
const TRANSIENT = new Set<AgentEvent['type']>(['artifact_draft', 'title'])

/** One chat's live state, owned by the main process. Windows only ever see copies of it. */
class ChatSession {
  state: TState
  seq = 0
  constructor(state: TState) {
    this.state = state
  }
}

/**
 * Holds every chat's authoritative state. Everything that happens in a chat goes through here: it is saved, folded into the
 * state, and sent to the attached windows. A window that reloads asks for a snapshot and carries on from there.
 */
export class SessionStore {
  private sessions = new Map<string, ChatSession>()
  private sinks = new Set<Sink>()

  constructor(private threads: ThreadStore) {}

  /** A window starts listening. Returns the chats that are working now, so it can load them. Attaching twice is harmless. */
  attach(sink: Sink): LiveChat[] {
    this.sinks.add(sink)
    return [...this.sessions].filter(([, s]) => s.state.status === 'running' || s.state.status === 'approval').map(([threadId, s]) => ({ threadId, status: s.state.status }))
  }

  detach(sink: Sink) {
    this.sinks.delete(sink)
  }

  snapshot(threadId: string): ChatSnapshot {
    const s = this.session(threadId)
    return { state: s.state, seq: s.seq }
  }

  /** Something happened in a chat. `threadId` is the chat that works; an artifact draft is shown in the chat that owns the artifact. */
  emit(threadId: string, event: AgentEvent) {
    const s = this.session(threadId) // before saving: a session made now must not also replay this event
    if (!NOT_SAVED.has(event.type)) this.threads.appendEvent(threadId, event)
    if (TRANSIENT.has(event.type)) {
      const target = event.type === 'artifact_draft' ? this.threads.resourceThreadId(threadId) : threadId
      this.broadcast({ threadId: target, seq: this.sessions.get(target)?.seq ?? 0, at: Date.now(), transient: true, item: { kind: 'event', event } })
      return
    }
    this.apply(threadId, s, { kind: 'event', event })
  }

  /** The user sent a message. */
  user(threadId: string, text: string, attachments: Attachment[], checkpointId: string | null) {
    const s = this.session(threadId)
    this.threads.appendUser(threadId, text, attachments, checkpointId)
    this.apply(threadId, s, { kind: 'user', text, ...(attachments.length ? { attachments } : {}) })
  }

  /** The saved history changed (a rewind): rebuild from it and tell the windows to replace what they have. */
  reload(threadId: string) {
    const s = this.session(threadId)
    s.state = fromItems(this.threads.load(threadId))
    this.apply(threadId, s, { kind: 'reset', state: s.state })
  }

  /** The chat is gone. */
  drop(threadId: string) {
    this.sessions.delete(threadId)
  }

  private session(threadId: string): ChatSession {
    let s = this.sessions.get(threadId)
    if (!s) {
      s = new ChatSession(fromItems(this.threads.load(threadId)))
      this.sessions.set(threadId, s)
    }
    return s
  }

  private apply(threadId: string, s: ChatSession, item: SessionItem) {
    const at = Date.now()
    s.state = foldItem(s.state, item, at)
    s.seq++
    this.broadcast({ threadId, seq: s.seq, at, item })
  }

  private broadcast(delta: ChatDelta) {
    for (const sink of [...this.sinks]) {
      if (sink.alive()) sink.send(delta)
      else this.sinks.delete(sink)
    }
  }
}
