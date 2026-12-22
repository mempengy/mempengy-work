import { signal } from '@preact/signals'
import type { HuddleInfo } from '../../../shared/ipc'
import { PRESET_HATS, type Hat } from '../../../shared/huddle/hats'
import { api } from '../api'

/** The experts the user can pick: the presets until their own are loaded. Past members are looked up here, by name, once the huddle is over. */
export const hatList = signal<Hat[]>(PRESET_HATS)
let hatsAsked = false
export function loadHats() {
  if (hatsAsked) return
  hatsAsked = true
  void api.hats.list().then((l) => { if (Array.isArray(l) && l.length) hatList.value = l }, () => undefined)
}

/** The huddle dialog is open (and, when the approval card asked, with its hats and goal). One dialog serves the chat and the approval card. */
export const huddleDialog = signal<{ goal?: string; hatIds?: string[]; draft?: boolean; /** Called once the dialog has started or extended the huddle. */ onDone?: () => void } | null>(null)

/** The running huddle of the open chat, or null. Kept up to date from `huddle_state` events and loaded when the chat opens. */
export const huddle = signal<HuddleInfo | null>(null)
/** Member thread id to name, for every member the open chat has had, so old messages keep their names. */
export const memberNames = signal<Record<string, string>>({})

/** A member's message while it is being written, by member. Shown as a ghost on the floor and replaced by the real message. */
export interface HuddleDraft { threadId: string; from: string; name: string; text: string; to?: string }
export const huddleDrafts = signal<Record<string, HuddleDraft>>({})

export function setHuddleDraft(d: HuddleDraft | null, from?: string) {
  const next = { ...huddleDrafts.value }
  if (d) next[d.from] = d
  else if (from) delete next[from]
  huddleDrafts.value = next
}
