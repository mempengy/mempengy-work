import { signal } from '@preact/signals'
import type { HuddleInfo } from '../../shared/ipc'

/** The running huddle of the open chat, or null. Kept up to date from `huddle_state` events and loaded when the chat opens. */
export const huddle = signal<HuddleInfo | null>(null)
/** Member thread id to name, for every member the open chat has had, so old messages keep their names. */
export const memberNames = signal<Record<string, string>>({})
