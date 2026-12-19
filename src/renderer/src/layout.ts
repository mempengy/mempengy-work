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

/** Right pane: closed until an artifact is created, viewed or updated. */
export const paneOpen = signal(false)
export const paneTab = signal('artifact')
