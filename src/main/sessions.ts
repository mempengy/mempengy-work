import type { Attachment } from '../shared/attachments'
import { afterRun, clearQueue, dequeue, emptyQueue, enqueue, nextToSend, resume, type Queue, type Queued } from '../shared/queue'
import type { AgentEvent } from '../shared/events'
import { foldItem, type ChatDelta, type ChatSnapshot, type LiveChat, type SessionItem } from '../shared/session'
import { fromItems, type TState } from '../shared/transcript'
import { randomUUID } from 'node:crypto'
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
    if (event.type === 'usage') this.threads.setUsage(threadId, { input: event.input, limit: event.limit })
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

  /** The chat was rewound: rebuild from the saved history, forget the context usage and the waiting messages, and tell the windows to replace what they have. */
  rewound(threadId: string) {
    const s = this.session(threadId)
    this.threads.setUsage(threadId, null)
    this.threads.setQueue(threadId, emptyQueue())
    s.state = fromItems(this.threads.load(threadId))
    this.apply(threadId, s, { kind: 'reset', state: s.state })
  }

  // ---- Messages typed while the agent is busy. They are kept here, so a reload cannot lose them or stall them. ----

  /** Returns false when the queue is full. */
  enqueue(threadId: string, text: string, attachments: Attachment[]): boolean {
    const q = enqueue(this.queueOf(threadId), { id: randomUUID(), text: text.trim(), attachments })
    if (!q) return false
    this.setQueue(threadId, q)
    return true
  }

  unqueue(threadId: string, id: string) {
    this.setQueue(threadId, dequeue(this.queueOf(threadId), id))
  }

  clearQueue(threadId: string) {
    this.setQueue(threadId, clearQueue())
  }

  resumeQueue(threadId: string) {
    this.setQueue(threadId, resume(this.queueOf(threadId)))
  }

  /**
   * The run just ended: a stop or error pauses the queue; otherwise this returns the next message to send, already taken off it.
   * With `resumed`, the user lifted a pause: the agent is free after a stop or an error too, so the next message goes.
   */
  takeNext(threadId: string, resumed = false): Queued | null {
    const status = this.session(threadId).state.status
    const q = resumed ? this.queueOf(threadId) : afterRun(this.queueOf(threadId), status)
    const free = resumed && (status === 'stopped' || status === 'error') ? 'idle' : status
    const next = nextToSend(q, free)
    this.setQueue(threadId, next ? next.rest : q)
    return next?.item ?? null
  }

  private queueOf(threadId: string): Queue {
    return this.session(threadId).state.queue ?? emptyQueue()
  }

  private setQueue(threadId: string, queue: Queue) {
    const s = this.session(threadId)
    if (queue === s.state.queue || (!s.state.queue && !queue.items.length && !queue.paused)) return
    this.threads.setQueue(threadId, queue)
    this.apply(threadId, s, { kind: 'queue', queue })
  }

  /** The chat is gone. */
  drop(threadId: string) {
    this.sessions.delete(threadId)
  }

  private session(threadId: string): ChatSession {
    let s = this.sessions.get(threadId)
    if (!s) {
      const { queue, usage } = this.threads.meta(threadId)
      s = new ChatSession({ ...fromItems(this.threads.load(threadId)), queue, usage })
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
