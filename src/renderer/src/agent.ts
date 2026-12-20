import type { Attachment } from '../../shared/attachments'
import { signal } from '@preact/signals'
import type { AskAnswer, Decision, ThreadEvent } from '../../shared/events'
import { activeId, invoke, materializeDraftThread, notice, refreshThreads, selectThread } from './state'
import { releasePending } from './attachments'
import { artifactTick, flushArtifact } from './components/ArtifactEditor'
import { onBrowserEvent } from './browser'
import { loadJobs, onJobEvent } from './jobs'
import { openTab } from './tabs'
import { setPane } from './layout'
import { applyEvent, applyUser, emptyState, fromItems, type TState } from '../../shared/transcript'
import { afterRun, clearQueue, dequeue, emptyQueue, enqueue, nextToSend, resume, type Queue } from '../../shared/queue'

/** Per-thread transcript state. Live events and persisted history feed the same reducer. */
export const states = signal<Record<string, TState>>({})

const set = (id: string, f: (s: TState) => TState) => (states.value = { ...states.value, [id]: f(states.value[id] ?? emptyState()) })
export const stateOf = (id: string | null) => (id && states.value[id]) || emptyState()

/** Bumped when files may have changed on disk, so the Files tab refetches. */
export const filesTick = signal(0)

/** A section the agent is writing right now, shown in the editor before the tool call finishes. */
export const draft = signal<{ threadId: string; artifactId?: number; heading: string; markdown: string } | null>(null)

const usageKey = (id: string) => `pengy.usage.${id}`

export function dispatch(te: ThreadEvent) {
  if (te.event.type === 'usage') localStorage.setItem(usageKey(te.threadId), JSON.stringify({ input: te.event.input, limit: te.event.limit }))
  if (te.event.type === 'title') {
    void refreshThreads()
    return
  }
  if (te.event.type === 'artifact_draft') {
    draft.value = { threadId: te.threadId, ...te.event }
    return
  }
  if (te.event.type === 'tool_end' || te.event.type === 'run_end' || te.event.type === 'error') draft.value = null
  if (te.event.type === 'tool_end' || te.event.type === 'run_end') filesTick.value++
  if ((te.event.type === 'tool_end' && /^(artifact_|a2ui_|flow_|html_)/.test(te.event.name)) || te.event.type === 'run_end') artifactTick.value++
  // A deck or Word file the agent just wrote opens in the pane.
  if (te.event.type === 'tool_end' && !te.event.error && /^write_(pptx|docx)$/.test(te.event.name)) {
    const m = /^Wrote (\S+\.(?:pptx|docx))/.exec(te.event.output)
    if (m) {
      openTab(te.threadId, { k: 'file', id: m[1] })
      setPane(te.threadId, true)
    }
  }
  set(te.threadId, (s) => applyEvent(s, te.event))
  if (te.event.type === 'run_end' || te.event.type === 'error') {
    void refreshThreads()
    drainQueue(te.threadId)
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
  const offAgent = window.pengy?.onAgentEvent(dispatch)
  const offBrowser = window.pengy?.onBrowserEvent(onBrowserEvent)
  const offJobs = window.pengy?.onJobEvent(onJobEvent)
  return () => (offAgent?.(), offBrowser?.(), offJobs?.())
}

export async function ensureLoaded(id: string) {
  if (states.value[id]) return
  void loadJobs(id)
  const items = await invoke('threads:load', id)
  if (!states.value[id]) {
    let usage: TState['usage']
    try {
      usage = JSON.parse(localStorage.getItem(usageKey(id)) ?? 'null') ?? undefined // last known, so the meter survives a restart
    } catch {}
    set(id, () => ({ ...fromItems(items), usage }))
  }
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
  await invoke('agent:send', id, text.trim(), attachments)
  // The main process may have emitted a model-change marker; append this turn after it.
  set(id, (s) => applyUser(s, text.trim(), attachments))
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

/** Reload a thread's transcript from disk, replacing any cached in-memory state. */
export async function reloadThread(id: string) {
  const items = await invoke('threads:load', id)
  let usage: TState['usage']
  try {
    usage = JSON.parse(localStorage.getItem(usageKey(id)) ?? 'null') ?? undefined
  } catch {}
  set(id, () => ({ ...fromItems(items), usage: items.length ? usage : undefined }))
}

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
