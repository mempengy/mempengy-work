import { signal } from '@preact/signals'

/** What the right pane can show. Documents exist whether or not they are open; a tab is just a view of one. */
export type Tab = { k: 'doc'; id: number } | { k: 'browser' } | { k: 'files' }
export const keyOf = (t: Tab) => (t.k === 'doc' ? `doc:${t.id}` : t.k)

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

/** Reopen the most recently closed tab. */
export function reopened(l: Layout): Layout {
  return l.closed.length ? opened(l, l.closed[0]) : l
}

export const activated = (l: Layout, key: string): Layout => (l.open.some((x) => keyOf(x) === key) ? { ...l, active: key } : l)

/** Forget document tabs whose document no longer exists. */
export function pruned(l: Layout, docIds: Set<number>): Layout {
  const keep = (t: Tab) => t.k !== 'doc' || docIds.has(t.id)
  if (l.open.every(keep) && l.closed.every(keep)) return l
  const open = l.open.filter(keep)
  const active = l.active && open.some((x) => keyOf(x) === l.active) ? l.active : open.length ? keyOf(open[0]) : null
  return { open, active, closed: l.closed.filter(keep) }
}

// ---- store: one layout per task, remembered across restarts ----

const KEY = (thread: string) => `pengy.tabs.${thread}`
export const layouts = signal<Record<string, Layout>>({})

const read = (thread: string): Layout | null => {
  try {
    const raw = globalThis.localStorage?.getItem(KEY(thread))
    const j = raw ? JSON.parse(raw) : null
    return j && Array.isArray(j.open) && Array.isArray(j.closed) ? { open: j.open, active: j.active ?? null, closed: j.closed } : null
  } catch {
    return null
  }
}

/** True if this task has a saved layout, so we do not apply "open the newest document" defaults over the user's choices. */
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
export const reopenTab = (thread: string) => update(thread, reopened)
export const activateTab = (thread: string, key: string) => update(thread, (l) => activated(l, key))
export const pruneTabs = (thread: string, docIds: Set<number>) => update(thread, (l) => pruned(l, docIds))
