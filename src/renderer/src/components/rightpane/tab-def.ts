import type { ComponentChildren } from 'preact'
import type { Tab } from '@/tabs'
import type { LucideIcon } from 'lucide-preact'

/** The tab of one kind. */
export type TabOf<K extends Tab['kind']> = Extract<Tab, { kind: K }>

/** What the pane knows about the chat's run, for the dot on a tab the agent is using. */
export interface RunInfo {
  /** The open chat. */
  threadId: string | null
  /** Whether a tool whose name starts with the prefix is running. */
  toolRunning: (prefix: string) => boolean
  /** Whether the agent is reading or changing files. */
  fileToolRunning: () => boolean
}

/** How a tab looks in the strip. Kept apart from its body so the strip and the pickers never load the editors. */
export interface TabInfo<T extends Tab> {
  meta: (t: T) => { icon: LucideIcon; fallback: string }
  label: (t: T) => string
  busy: (t: T, run: RunInfo) => boolean
}

export interface BodyProps<T extends Tab> {
  tab: T
  threadId: string | null
  /** Whether the pane itself is open. */
  open: boolean
  dark: boolean
}
export type TabBodyDef<T extends Tab> = (p: BodyProps<T>) => ComponentChildren

/**
 * A feature (huddle, side chats, sub-agents) owns the tabs it adds: it exports a slice of these maps for its kinds.
 * `right-pane/tab-info.ts` and `TabBody.tsx` spread the slices together and type the result as the full map, so a kind
 * nobody defines fails to compile.
 */
export type TabInfoMap = { [K in Tab['kind']]: TabInfo<TabOf<K>> }
export type TabBodyMap = { [K in Tab['kind']]: TabBodyDef<TabOf<K>> }
export type TabInfoSlice<K extends Tab['kind']> = Pick<TabInfoMap, K>
export type TabBodySlice<K extends Tab['kind']> = Pick<TabBodyMap, K>
