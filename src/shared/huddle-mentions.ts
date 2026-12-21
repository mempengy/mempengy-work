import type { Hat } from './hats'

/** A line of the @ menu: a member of this huddle, one that was in this chat before, or an expert not yet in it. */
export interface MentionItem {
  group: 'In this huddle' | 'In this chat before' | 'Bring in an expert'
  name: string
  hatId: string
  hint: string
  /** The member is in this huddle now. */
  active: boolean
}

export interface MentionContext {
  /** Active members of the open chat's huddle (not removed). */
  members: { name: string; hatId: string; doing: string; status: string }[]
  /** Member names this chat had before, with the expert each one is. */
  past: { name: string; hatId: string }[]
  hats: Hat[]
}

/** The word after an @ at the end of the draft, or null when the draft does not end in one. */
export function mentionQuery(draft: string): string | null {
  const m = /(?:^|\s)@([A-Za-z0-9_-]*)$/.exec(draft)
  return m ? m[1] : null
}

/** The menu items that match what is typed after @: names that start with it, in any case. */
export function mentionItems(query: string, ctx: MentionContext): MentionItem[] {
  const q = query.toLowerCase()
  const starts = (name: string) => name.toLowerCase().startsWith(q)
  const activeIds = new Set(ctx.members.map((m) => m.hatId))
  const items: MentionItem[] = []
  for (const m of ctx.members) {
    if (starts(m.name)) items.push({ group: 'In this huddle', name: m.name, hatId: m.hatId, hint: m.doing || m.status, active: true })
  }
  const seen = new Set<string>(activeIds)
  for (const p of ctx.past) {
    if (seen.has(p.hatId) || !starts(p.name)) continue
    seen.add(p.hatId)
    items.push({ group: 'In this chat before', name: p.name, hatId: p.hatId, hint: 'Rejoins with what it knew', active: false })
  }
  for (const h of ctx.hats) {
    if (seen.has(h.id) || !starts(h.name)) continue
    items.push({ group: 'Bring in an expert', name: h.name, hatId: h.id, hint: h.short, active: false })
  }
  return items
}

/** Replaces the @ word at the end of the draft with @Name and a space. */
export function applyMention(draft: string, name: string): string {
  return draft.replace(/@([A-Za-z0-9_-]*)$/, `@${name} `)
}

/** The experts a message names with @. Names match hats in any case; a name that is no expert is left out. */
export function mentionedHats(text: string, hats: Hat[]): Hat[] {
  const out: Hat[] = []
  for (const m of text.matchAll(/@([A-Za-z][\w-]*)/g)) {
    const hat = hats.find((h) => h.name.toLowerCase() === m[1].toLowerCase())
    if (hat && !out.includes(hat)) out.push(hat)
  }
  return out
}
