import { signal } from '@preact/signals'
import { api } from '@/api'
import type { OfficeLiveRequest } from '../../../shared/office'

// What the editors share with the rest of the app. It lives apart from them so the app does not load an editor just to read it.

export const historyOpen = signal(false)
export const flowHistoryOpen = signal(false)
/** The open document's list of headings: whether there is one to show, and whether the pane is wide enough to keep it beside the text. */
export const outlineListed = signal(false)
export const outlineRail = signal(false)
/** Narrow pane: the list is open over the text. Wide pane: the user has put it away. */
export const outlineOpen = signal(false)
export const outlineHidden = signal(false)
/** Bumped when the agent may have changed an artifact. */
export const artifactTick = signal(0)

let flush: (() => Promise<void>) | null = null
let flushOffice_: (() => Promise<void>) | null = null
let answer: ((r: OfficeLiveRequest) => Promise<unknown>) | null = null

/** Set by the mounted document editor: writes any unsaved typing to the store now. */
export const setArtifactFlush = (f: (() => Promise<void>) | null) => void (flush = f)
export const currentArtifactFlush = () => flush
export const flushArtifact = () => flush?.() ?? Promise.resolve()

/** Set by the mounted Office editor: saves any unsaved changes now. */
export const setOfficeFlush = (f: (() => Promise<void>) | null) => void (flushOffice_ = f)
export const flushOffice = () => flushOffice_?.() ?? Promise.resolve()

/** Set by the mounted Office pane: answers the agent's tools, so their edit shows in the open editor. */
export const setOfficeAnswer = (f: ((r: OfficeLiveRequest) => Promise<unknown>) | null) => void (answer = f)

// Registered at start-up, not with the editor, so a request from the agent is always answered (with nothing when no editor is open).
window.pengy?.onOfficeLive(async (r) => {
  const value = await answer?.(r).catch((e) => void console.error('Live edit failed', e))
  void api.office.liveReply(r.rid, value ?? null)
})
