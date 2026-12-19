import { effect, signal } from '@preact/signals'

const load = (k: string, d: number) => {
  const v = Number(localStorage.getItem(k))
  return v > 0 ? v : d
}

export const SIDEBAR = { min: 200, max: 420, def: 256 }
export const PANE = { min: 320, max: 1100, def: 640 }
export const CHAT_MIN = 400

export const sidebarW = signal(load('pengy.sidebarW', SIDEBAR.def))
export const paneW = signal(load('pengy.paneW', PANE.def))
/** True while a pane divider is being dragged: transitions off, native browser view hidden. */
export const dragging = signal(false)

effect(() => localStorage.setItem('pengy.sidebarW', String(sidebarW.value)))
effect(() => localStorage.setItem('pengy.paneW', String(paneW.value)))

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** Count of open HTML overlays (dialogs). The native browser view paints above HTML, so it hides while this is > 0. */
export const overlays = signal(0)

/** Right pane: collapsed by default; after that, whatever the user (or the agent showing something) last left it as, per task. */
export const paneOpen = signal(false)

const PANE_KEY = (thread: string) => `pengy.pane.${thread}`
let paneThread: string | null = null

/** Switch the pane to a task: show it the way that task was left, or collapsed if it never was opened. */
export function focusPane(thread: string | null) {
  if (thread === paneThread) return
  paneThread = thread
  let open = false
  try {
    open = !!thread && localStorage.getItem(PANE_KEY(thread)) === '1'
  } catch {
    /* storage unavailable: stay collapsed */
  }
  paneOpen.value = open
}

/** Open or collapse a task's pane and remember it. Only the task on screen changes what is drawn. */
export function setPane(thread: string | null, open: boolean) {
  if (!thread) return
  try {
    localStorage.setItem(PANE_KEY(thread), open ? '1' : '0')
  } catch {
    /* remembered for this session only */
  }
  if (thread === paneThread) paneOpen.value = open
}
