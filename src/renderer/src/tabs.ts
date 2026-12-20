import { signal } from '@preact/signals'

/** What the right pane can show. Documents exist whether or not they are open; a tab is just a view of one. */
export type Tab = { k: 'doc'; id: number } | { k: 'flow'; id: number } | { k: 'a2ui'; id: number } | { k: 'html'; id: number } | { k: 'browser'; id: string; url?: string; title?: string } | { k: 'files' } | { k: 'jobs' } | { k: 'sideChats' } | { k: 'sideChat'; id: string; title?: string } | { k: 'file'; id: string } | { k: 'trace'; id: string }
export const keyOf = (t: Tab) => (t.k === 'files' || t.k === 'jobs' || t.k === 'sideChats' ? t.k : `${t.k}:${t.id}`)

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
    if (t.k !== 'sideChat' || t.id !== id || t.title === title) return t
    changed = true
    return { ...t, title }
  }
  const open = l.open.map(apply)
  const closed = l.closed.map(apply)
  return changed ? { ...l, open, closed } : l
}

/** Forget document/flow/a2ui/html tabs whose artifact no longer exists. */
export function pruned(l: Layout, docIds: Set<number>): Layout {
  const keep = (t: Tab) => (t.k !== 'doc' && t.k !== 'flow' && t.k !== 'a2ui' && t.k !== 'html') || docIds.has(t.id)
  if (l.open.every(keep) && l.closed.every(keep)) return l
  const open = l.open.filter(keep)
  const active = l.active && open.some((x) => keyOf(x) === l.active) ? l.active : open.length ? keyOf(open[0]) : null
  return { open, active, closed: l.closed.filter(keep) }
}

// ---- store: one layout per chat, remembered across restarts ----

const KEY = (thread: string) => `pengy.tabs.${thread}`
export const layouts = signal<Record<string, Layout>>({})

const read = (thread: string): Layout | null => {
  try {
    const raw = globalThis.localStorage?.getItem(KEY(thread))
    const j = raw ? JSON.parse(raw) : null
    if (!j || !Array.isArray(j.open) || !Array.isArray(j.closed)) return null
    // Layouts saved before there were several browser tabs have a browser tab without an id.
    const fix = (t: any): Tab => (t.k === 'browser' && !t.id ? { ...t, id: 'legacy' } : t)
    // Entries from older layouts that have no tab kind would draw an empty tab; drop them.
    const valid = (t: { k?: unknown } | null) => !!t && typeof t.k === "string"
    const open = j.open.map(fix).filter(valid)
    let active = j.active === 'browser' ? 'browser:legacy' : j.active ?? null
    if (active && !open.some((t: Tab) => keyOf(t) === active)) active = open.length ? keyOf(open[open.length - 1]) : null
    return { open, active, closed: j.closed.map(fix).filter(valid) }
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
  const hit = (t: Tab) => t.k === 'browser' && t.id === id
  const l = layoutOf(thread)
  const cur = [...l.open, ...l.closed].find(hit) as Extract<Tab, { k: 'browser' }> | undefined
  if (!cur || ((patch.url === undefined || patch.url === cur.url) && (patch.title === undefined || patch.title === cur.title))) return
  const apply = (t: Tab): Tab => (hit(t) ? { ...(t as any), ...patch } : t)
  update(thread, (l) => ({ ...l, open: l.open.map(apply), closed: l.closed.map(apply) }))
}

export const pruneTabs = (thread: string, docIds: Set<number>) => update(thread, (l) => pruned(l, docIds))
