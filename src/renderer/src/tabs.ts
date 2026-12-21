import { signal } from '@preact/signals'
import { assertNever } from '../../shared/assert-never'
import { isRecord } from '../../shared/guards'

/** What the right pane can show. Documents exist whether or not they are open; a tab is just a view of one. */
export type Tab = { kind: 'doc'; id: number } | { kind: 'flow'; id: number } | { kind: 'a2ui'; id: number } | { kind: 'html'; id: number } | { kind: 'office'; id: number } | { kind: 'browser'; id: string; url?: string; title?: string } | { kind: 'artifacts' } | { kind: 'files' } | { kind: 'changes' } | { kind: 'jobs' } | { kind: 'sideChats' } | { kind: 'sideChat'; id: string; title?: string } | { kind: 'file'; id: string } | { kind: 'trace'; id: string } | { kind: 'moderator' } | { kind: 'experts' } | { kind: 'diff'; id: string; start: string; end: string; path: string }
type BrowserTab = Extract<Tab, { kind: 'browser' }>

export function keyOf(t: Tab): string {
  switch (t.kind) {
    case 'files':
    case 'changes':
    case 'artifacts':
    case 'jobs':
    case 'sideChats':
    case 'moderator':
    case 'experts':
      return t.kind // there is only one of each
    case 'doc':
    case 'flow':
    case 'a2ui':
    case 'html':
    case 'office':
    case 'browser':
    case 'sideChat':
    case 'file':
    case 'trace':
    case 'diff':
      return `${t.kind}:${t.id}`
    default:
      return assertNever(t)
  }
}

export interface Layout {
  open: Tab[]
  active: string | null
  closed: Tab[] // most recently closed first
}
export const emptyLayout = (): Layout => ({ open: [], active: null, closed: [] })

const MAX_CLOSED = 10

// ---- pure transitions (tested without a UI) ----

/** Open a tab (or just focus it if already open). Opening removes it from the recently closed list. */
export function opened(l: Layout, t: Tab, activate = true): Layout {
  const k = keyOf(t)
  const open = l.open.some((x) => keyOf(x) === k) ? l.open : [...l.open, t]
  return { open, active: activate || l.active === null ? k : l.active, closed: l.closed.filter((x) => keyOf(x) !== k) }
}

/** Close a tab. If it was active, the neighbour to its right (else left) takes over. */
export function closed(l: Layout, key: string): Layout {
  const i = l.open.findIndex((x) => keyOf(x) === key)
  if (i < 0) return l
  const open = l.open.filter((_, j) => j !== i)
  const active = l.active !== key ? l.active : open.length ? keyOf(open[Math.min(i, open.length - 1)]) : null
  return { open, active, closed: [l.open[i], ...l.closed.filter((x) => keyOf(x) !== key)].slice(0, MAX_CLOSED) }
}

/** Remove a tab entirely, including the recently-closed list (used when its underlying item is deleted). */
export function forgotten(l: Layout, key: string): Layout {
  const open = l.open.filter((t) => keyOf(t) !== key)
  const closed = l.closed.filter((t) => keyOf(t) !== key)
  if (open.length === l.open.length && closed.length === l.closed.length) return l
  const removedAt = l.open.findIndex((t) => keyOf(t) === key)
  const active = l.active === key ? (open.length ? keyOf(open[Math.max(0, Math.min(removedAt, open.length - 1))]) : null) : l.active
  return { open, active, closed }
}

/** Reopen the most recently closed tab. */
export function reopened(l: Layout): Layout {
  return l.closed.length ? opened(l, l.closed[0]) : l
}

export const activated = (l: Layout, key: string): Layout => (l.open.some((x) => keyOf(x) === key) ? { ...l, active: key } : l)

export function retitledSideChat(l: Layout, id: string, title: string): Layout {
  let changed = false
  const apply = (t: Tab): Tab => {
    if (t.kind !== 'sideChat' || t.id !== id || t.title === title) return t
    changed = true
    return { ...t, title }
  }
  const open = l.open.map(apply)
  const closed = l.closed.map(apply)
  return changed ? { ...l, open, closed } : l
}

/** Forget document/flow/a2ui/html/office tabs whose artifact no longer exists. */
export function pruned(l: Layout, docIds: Set<number>): Layout {
  const keep = (t: Tab) => (t.kind !== 'doc' && t.kind !== 'flow' && t.kind !== 'a2ui' && t.kind !== 'html' && t.kind !== 'office') || docIds.has(t.id)
  if (l.open.every(keep) && l.closed.every(keep)) return l
  const open = l.open.filter(keep)
  const active = l.active && open.some((x) => keyOf(x) === l.active) ? l.active : open.length ? keyOf(open[0]) : null
  return { open, active, closed: l.closed.filter(keep) }
}

// ---- store: one layout per chat, remembered across restarts ----

const KEY = (thread: string) => `pengy.tabs.${thread}`
export const layouts = signal<Record<string, Layout>>({})

/**
 * Layouts saved by older versions: the tag was called `k`, and before there were several browser tabs a
 * browser tab had no id. Entries without any tag would draw an empty tab, so they come back as null.
 */
function migrateTab(raw: unknown): Tab | null {
  if (!isRecord(raw)) return null
  const { k, ...rest } = raw
  const tagged = typeof raw.kind === 'string' ? raw : typeof k === 'string' ? { ...rest, kind: k } : null
  if (!tagged) return null
  const tab = tagged.kind === 'browser' && !tagged.id ? { ...tagged, id: 'legacy' } : tagged
  return tab as Tab // only the tag is checked: a layout is the app's own earlier save, not outside input
}
const isTab = (t: Tab | null): t is Tab => t !== null

const read = (thread: string): Layout | null => {
  try {
    const raw = globalThis.localStorage?.getItem(KEY(thread))
    const j = raw ? JSON.parse(raw) : null
    if (!j || !Array.isArray(j.open) || !Array.isArray(j.closed)) return null
    const open = j.open.map(migrateTab).filter(isTab)
    let active = j.active === 'browser' ? 'browser:legacy' : j.active ?? null
    if (active && !open.some((t: Tab) => keyOf(t) === active)) active = open.length ? keyOf(open[open.length - 1]) : null
    return { open, active, closed: j.closed.map(migrateTab).filter(isTab) }
  } catch {
    return null
  }
}

/** True if this chat has a saved layout, so we do not apply "open the newest document" defaults over the user's choices. */
export const hasLayout = (thread: string) => {
  const l = layouts.value[thread] ?? read(thread)
  return !!l && (l.open.length > 0 || l.closed.length > 0) // a blank layout is the same as none
}

export function layoutOf(thread: string | null): Layout {
  if (!thread) return emptyLayout()
  return layouts.value[thread] ?? read(thread) ?? emptyLayout()
}

export function update(thread: string, f: (l: Layout) => Layout) {
  const cur = layoutOf(thread)
  const next = f(cur)
  if (next === cur) return // nothing changed: do not save a layout the user never made
  layouts.value = { ...layouts.value, [thread]: next }
  try {
    globalThis.localStorage?.setItem(KEY(thread), JSON.stringify(next))
  } catch {
    /* storage full or unavailable: the layout just will not survive a restart */
  }
}

export const openTab = (thread: string, t: Tab, activate = true) => update(thread, (l) => opened(l, t, activate))
export const closeTab = (thread: string, key: string) => update(thread, (l) => closed(l, key))
export const forgetTab = (thread: string, key: string) => update(thread, (l) => forgotten(l, key))
export const reopenTab = (thread: string) => update(thread, reopened)
export const activateTab = (thread: string, key: string) => update(thread, (l) => activated(l, key))
export function updateSideChatTitle(thread: string, id: string, title: string) {
  update(thread, (l) => retitledSideChat(l, id, title))
}
/** Remember a browser tab's latest URL and title, so it can be reopened and labelled. */
export function patchBrowser(thread: string, id: string, patch: { url?: string; title?: string }) {
  const isThisTab = (t: Tab): t is BrowserTab => t.kind === 'browser' && t.id === id
  const l = layoutOf(thread)
  const cur = [...l.open, ...l.closed].find(isThisTab)
  if (!cur || ((patch.url === undefined || patch.url === cur.url) && (patch.title === undefined || patch.title === cur.title))) return
  const apply = (t: Tab): Tab => (isThisTab(t) ? { ...t, ...patch } : t)
  update(thread, (l) => ({ ...l, open: l.open.map(apply), closed: l.closed.map(apply) }))
}

export const pruneTabs = (thread: string, docIds: Set<number>) => update(thread, (l) => pruned(l, docIds))
