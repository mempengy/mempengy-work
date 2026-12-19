import { signal } from '@preact/signals'
import type { Decision, ThreadEvent } from '../../shared/events'
import { activeId, invoke, refreshThreads } from './state'
import { artifactTick, flushArtifact } from './components/ArtifactEditor'
import { paneOpen } from './layout'
import { layoutOf, openTab } from './tabs'
import { applyEvent, applyUser, emptyState, fromItems, type TState } from './transcript'

/** Per-thread transcript state. Live events and persisted history feed the same reducer. */
export const states = signal<Record<string, TState>>({})

const set = (id: string, f: (s: TState) => TState) => (states.value = { ...states.value, [id]: f(states.value[id] ?? emptyState()) })
export const stateOf = (id: string | null) => (id && states.value[id]) || emptyState()

/** Bumped when files may have changed on disk, so the Files tab refetches. */
export const filesTick = signal(0)

export function dispatch(te: ThreadEvent) {
  // When the agent starts browsing, show the browser: the first time it is used while closed, open it and bring it forward.
  if (te.event.type === 'tool_start' && te.event.call.name.startsWith('browser_') && !layoutOf(te.threadId).open.some((t) => t.k === 'browser')) {
    openTab(te.threadId, { k: 'browser' })
    if (te.threadId === activeId.value) paneOpen.value = true
  }
  if (te.event.type === 'tool_end' || te.event.type === 'run_end') filesTick.value++
  if ((te.event.type === 'tool_end' && te.event.name.startsWith('artifact_')) || te.event.type === 'run_end') artifactTick.value++
  set(te.threadId, (s) => applyEvent(s, te.event))
  if (te.event.type === 'run_end' || te.event.type === 'error') void refreshThreads()
}

export function connectAgent() {
  return window.pengy?.onAgentEvent(dispatch)
}

export async function ensureLoaded(id: string) {
  if (states.value[id]) return
  const items = await invoke('threads:load', id)
  if (!states.value[id]) set(id, () => fromItems(items))
}

export async function sendMessage(text: string) {
  const id = activeId.value
  if (!id || !text.trim()) return
  set(id, (s) => applyUser(s, text.trim()))
  await flushArtifact() // the agent must see what the user just typed
  await invoke('agent:send', id, text.trim())
  void refreshThreads() // first message renames the thread
}

export async function stopRun() {
  if (activeId.value) await invoke('agent:stop', activeId.value)
}

export async function decide(decisions: Decision[]) {
  if (activeId.value) await invoke('agent:resume', activeId.value, decisions)
}
