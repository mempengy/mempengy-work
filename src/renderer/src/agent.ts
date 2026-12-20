import type { Attachment } from '../../shared/attachments'
import { signal } from '@preact/signals'
import type { AskAnswer, Decision } from '../../shared/events'
import { foldItem, type ChatDelta } from '../../shared/session'
import { activeId, invoke, materializeDraftThread, notice, refreshThreads, selectThread } from './state'
import { releasePending } from './attachments'
import { artifactTick, flushArtifact } from './components/ArtifactEditor'
import { onBrowserEvent } from './browser'
import { loadJobs, onJobEvent } from './jobs'
import { openTab } from './tabs'
import { setPane } from './layout'
import { emptyState, type TState } from '../../shared/transcript'
import { afterRun, clearQueue, dequeue, emptyQueue, enqueue, nextToSend, resume, type Queue } from '../../shared/queue'

/**
 * Per-thread transcript state. The main process owns it: this is a copy, made from a snapshot and kept current by the
 * deltas that follow. It can be thrown away at any time (a reload does) and fetched again.
 */
export const states = signal<Record<string, TState>>({})

const put = (id: string, s: TState) => (states.value = { ...states.value, [id]: s })
export const stateOf = (id: string | null) => (id && states.value[id]) || emptyState()

/** The last delta applied to each chat's copy. Absent: no snapshot yet. */
const seqs = new Map<string, number>()
/** Chats whose snapshot is on its way, and the deltas that arrived meanwhile. */
const inflight = new Map<string, Promise<void>>()
const held = new Map<string, ChatDelta[]>()

/** Bumped when files may have changed on disk, so the Files tab refetches. */
export const filesTick = signal(0)

/** A section the agent is writing right now, shown in the editor before the tool call finishes. */
export const draft = signal<{ threadId: string; artifactId?: number; heading: string; markdown: string } | null>(null)

const usageKey = (id: string) => `pengy.usage.${id}`
/** Usage is not saved with the chat, so a chat rebuilt after a restart shows the last one this window remembers. */
const withUsage = (id: string, s: TState): TState => {
  if (s.usage || !s.blocks.length) return s
  try {
    const usage = JSON.parse(localStorage.getItem(usageKey(id)) ?? 'null') ?? undefined
    return usage ? { ...s, usage } : s
  } catch {
    return s
  }
}

/** Fetch the chat's current state and carry on from there. Used for a first look, and whenever the copy cannot be trusted (a delta was missed). */
function sync(id: string, early: ChatDelta[] = []): Promise<void> {
  held.set(id, [...(held.get(id) ?? []), ...early])
  const running = inflight.get(id)
  if (running) return running
  const p = (async () => {
    try {
      const snap = await invoke('chat:snapshot', id)
      seqs.set(id, snap.seq)
      put(id, withUsage(id, snap.state))
      const later = (held.get(id) ?? []).filter((d) => d.seq > snap.seq).sort((a, b) => a.seq - b.seq)
      inflight.delete(id)
      held.delete(id)
      for (const d of later) onDelta(d)
    } finally {
      inflight.delete(id)
      held.delete(id)
    }
  })()
  inflight.set(id, p)
  return p
}

/** A change to a chat, from the main process. Applied in order; if one is missing, the chat is fetched again. */
export function onDelta(d: ChatDelta) {
  if (d.transient) return showTransient(d)
  if (inflight.has(d.threadId)) return void held.get(d.threadId)?.push(d)
  const last = seqs.get(d.threadId)
  if (last === undefined || d.seq > last + 1) return void sync(d.threadId, [d]) // a chat not seen yet (its run is under way), or one we missed part of
  if (d.seq <= last) return // already in the snapshot
  seqs.set(d.threadId, d.seq)
  const id = d.threadId
  if (d.item.kind === 'event') react(id, d.item.event)
  put(id, foldItem(stateOf(id), d.item, d.at))
  if (d.item.kind === 'event' && (d.item.event.type === 'run_end' || d.item.event.type === 'error')) {
    void refreshThreads()
    drainQueue(id)
  }
}

/** Things that are shown or acted on once and are not part of the transcript. */
function showTransient(d: ChatDelta) {
  if (d.item.kind !== 'event') return
  const ev = d.item.event
  if (ev.type === 'title') void refreshThreads()
  if (ev.type === 'artifact_draft') draft.value = { threadId: d.threadId, ...ev }
}

/** What the rest of the interface does when a chat event goes by. */
function react(id: string, ev: import('../../shared/events').AgentEvent) {
  if (ev.type === 'usage') localStorage.setItem(usageKey(id), JSON.stringify({ input: ev.input, limit: ev.limit }))
  if (ev.type === 'tool_end' || ev.type === 'run_end' || ev.type === 'error') draft.value = null
  if (ev.type === 'tool_end' || ev.type === 'run_end') filesTick.value++
  if ((ev.type === 'tool_end' && /^(artifact_|a2ui_|flow_|html_)/.test(ev.name)) || ev.type === 'run_end') artifactTick.value++
  // A deck or Word file the agent just wrote opens in the pane.
  if (ev.type === 'tool_end' && !ev.error && /^write_(pptx|docx)$/.test(ev.name)) {
    const m = /^Wrote (\S+\.(?:pptx|docx))/.exec(ev.output)
    if (m) {
      openTab(id, { k: 'file', id: m[1] })
      setPane(id, true)
    }
  }
}

// ---- Messages typed while the agent is busy. They send one by one, as each run ends. ----
const queueKey = (id: string) => `pengy.queue.${id}`
const loadQueue = (id: string): Queue => {
  try {
    return JSON.parse(localStorage.getItem(queueKey(id)) ?? 'null') ?? emptyQueue()
  } catch {
    return emptyQueue()
  }
}
export const queues = signal<Record<string, Queue>>({})
export const queueOf = (id: string | null): Queue => (id && (queues.value[id] ?? loadQueue(id))) || emptyQueue()
const setQueue = (id: string, q: Queue) => {
  queues.value = { ...queues.value, [id]: q }
  if (q.items.length || q.paused) localStorage.setItem(queueKey(id), JSON.stringify(q))
  else localStorage.removeItem(queueKey(id))
}

/** After a run ends: a stop or error pauses the queue; a clean finish sends the next message. */
function drainQueue(id: string) {
  const status = stateOf(id).status
  const q = afterRun(queueOf(id), status)
  if (q !== queueOf(id)) setQueue(id, q)
  const n = nextToSend(q, status)
  if (!n) return
  setQueue(id, n.rest)
  void sendTo(id, n.item.text, n.item.attachments)
}

/** Queue a message for the active chat. Returns false when the queue is full. */
export function queueMessage(text: string, attachments: Attachment[] = []): boolean {
  const id = activeId.value
  if (!id || (!text.trim() && !attachments.length)) return true
  const q = enqueue(queueOf(id), { id: crypto.randomUUID(), text: text.trim(), attachments })
  if (!q) return false
  setQueue(id, q)
  return true
}
export const unqueue = (qid: string) => activeId.value && setQueue(activeId.value, dequeue(queueOf(activeId.value), qid))
export const clearQueued = () => activeId.value && setQueue(activeId.value, clearQueue())
export function resumeQueue() {
  const id = activeId.value
  if (!id) return
  setQueue(id, resume(queueOf(id)))
  drainQueue(id)
}

export function connectAgent() {
  const offAgent = window.pengy?.onChatDelta(onDelta)
  const offBrowser = window.pengy?.onBrowserEvent(onBrowserEvent)
  const offJobs = window.pengy?.onJobEvent(onJobEvent)
  // Listening first, then attaching: runs already under way (the page was reloaded) are loaded and carry on live.
  void invoke('chat:attach').then((live) => live.forEach((c) => void ensureLoaded(c.threadId)))
  return () => (offAgent?.(), offBrowser?.(), offJobs?.())
}

export async function ensureLoaded(id: string) {
  if (inflight.has(id)) return inflight.get(id)
  if (seqs.has(id)) return
  void loadJobs(id)
  await sync(id)
}

export async function sendMessage(text: string, attachments: Attachment[] = []) {
  if (!text.trim() && !attachments.length) return
  let id = activeId.value
  if (!id) {
    const t = await materializeDraftThread()
    releasePending('__draft__')
    id = t.id
  }
  return sendTo(id, text, attachments)
}

export async function sendThreadMessage(id: string, text: string, attachments: Attachment[] = []) {
  return sendTo(id, text, attachments)
}

async function sendTo(id: string, text: string, attachments: Attachment[] = []) {
  if (!text.trim() && !attachments.length) return
  await flushArtifact() // the agent must see what the user just typed
  await invoke('agent:send', id, text.trim(), attachments) // the chat shows the message once the main process confirms it
  void refreshThreads() // first message renames the thread
}

/** Stop the run. At an approval prompt the run is paused, so reject the pending calls and stop before it goes on. */
export async function stopRun() {
  const id = activeId.value
  if (!id) return
  return stopThread(id)
}

export async function stopThread(id: string) {
  const st = stateOf(id)
  if (st.status === 'approval') {
    const asking = [...st.blocks].reverse().find((b) => b.kind === 'ask' && b.status === 'pending')
    if (asking && asking.kind === 'ask') await invoke('agent:answer', id, asking.callId, null)
    const pending = [...st.blocks].reverse().find((b) => b.kind === 'approval' && b.status === 'pending')
    if (pending && pending.kind === 'approval') {
      await invoke('agent:resume', id, pending.requests.map(() => ({ type: 'reject' as const, message: 'Stopped by the user.' })))
    }
  }
  await invoke('agent:stop', id)
}

export async function answerQuestions(callId: string, answers: AskAnswer[] | null) {
  if (activeId.value) await invoke('agent:answer', activeId.value, callId, answers)
}

export async function answerThreadQuestions(threadId: string, callId: string, answers: AskAnswer[] | null) {
  await invoke('agent:answer', threadId, callId, answers)
}

export async function decide(decisions: Decision[]) {
  if (activeId.value) await invoke('agent:resume', activeId.value, decisions)
}

export async function decideThread(threadId: string, decisions: Decision[]) {
  await invoke('agent:resume', threadId, decisions)
}

export async function createSideChat(parentId: string, source: import('../../shared/ipc').SideChatSource, userIndex?: number) {
  try {
    if (['running', 'approval'].includes(stateOf(parentId).status)) throw new Error('Wait for the main chat to finish before starting a side chat.')
    await flushArtifact()
    const child = await invoke('threads:createSideChat', parentId, userIndex, source)
    await refreshThreads()
    await ensureLoaded(child.id)
    openTab(parentId, { k: 'sideChats' }, false)
    openTab(parentId, { k: 'sideChat', id: child.id, title: child.title })
    setPane(parentId, true)
    return child
  } catch (e: any) {
    notice.value = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    return null
  }
}

/** Fetch a thread's state again, replacing the copy. */
export const reloadThread = (id: string) => sync(id)

/** Rewind a thread to right before the given user message (0-based), returning its text and attachments for editing. */
export async function rewindTo(threadId: string, userIndex: number): Promise<{ text: string; attachments?: Attachment[] } | null> {
  try {
    const res = await invoke('threads:rewind', threadId, userIndex)
    setQueue(threadId, clearQueue())
    localStorage.removeItem(usageKey(threadId))
    await reloadThread(threadId)
    void refreshThreads()
    return res
  } catch (e: any) {
    notice.value = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    return null
  }
}

/** Fork a conversation (either the whole thread or up to the end of a specific user turn) and switch to it. */
export async function forkThread(threadId: string, userIndex?: number) {
  try {
    const forked = await invoke('threads:fork', threadId, userIndex)
    await refreshThreads()
    await selectThread(forked.id)
    return forked
  } catch (e: any) {
    notice.value = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    return null
  }
}
