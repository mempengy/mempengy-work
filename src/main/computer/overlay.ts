/**
 * What the user sees while a chat controls the computer: a pill at the top of the screen with a Stop button, and the agent's own
 * cursor moving to each target. Both are windows of ours, which the agent is refused and window screenshots leave out. The cursor
 * is for show only: it lets every click through, and never takes focus.
 */
import { BrowserWindow, screen, type Rectangle } from 'electron'
import { AGENT_CURSOR_COLOR, AGENT_CURSOR_INNER_HTML, AGENT_CURSOR_RING_KEYFRAMES, AGENT_CURSOR_TRANSITION } from '../agent-cursor'

export interface Step {
  /** What is being done, for the pill and the cursor's label. */
  text: string
  /** Where on screen, in points. Left out when there is no one place, or another window covers it. */
  point?: { x: number; y: number }
}

export const STOP_KEYS = '⌃⌥⌘⎋'

const overlays = new WeakSet<BrowserWindow>()
/** Whether a window is one of these, not the app's own. */
export const isOverlay = (w: BrowserWindow) => overlays.has(w)

const CURSOR = `<body style="margin:0;overflow:hidden">
<div id=c style="position:fixed;left:0;top:0;opacity:0;transition:${AGENT_CURSOR_TRANSITION};pointer-events:none">
${AGENT_CURSOR_INNER_HTML}
</div></body>`

const PILL = `<body style="margin:0;overflow:hidden;font:500 13px -apple-system,system-ui;display:flex;justify-content:center">
<div style="display:flex;align-items:center;gap:10px;height:36px;margin-top:4px;padding:0 6px 0 14px;background:#111;color:#fff;border-radius:18px;max-width:100%">
<span style="width:8px;height:8px;border-radius:50%;background:${AGENT_CURSOR_COLOR};flex:none"></span>
<span id=t style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></span>
<a href="https://stop.invalid/" style="flex:none;color:#111;background:#fff;border-radius:13px;padding:4px 10px;text-decoration:none;cursor:default">Stop ${STOP_KEYS}</a>
</div></body>`

const page = (html: string) => `data:text/html;charset=utf-8,${encodeURIComponent(html)}`

function floating(bounds: Rectangle): BrowserWindow {
  const w = new BrowserWindow({ ...bounds, frame: false, transparent: true, hasShadow: false, focusable: false, show: false, resizable: false, movable: false, skipTaskbar: true, enableLargerThanScreen: true, webPreferences: { sandbox: true } })
  overlays.add(w)
  w.setAlwaysOnTop(true, 'screen-saver')
  return w
}

export class ComputerOverlay {
  private pill: Promise<BrowserWindow> | null = null
  private cursor: Promise<BrowserWindow> | null = null

  constructor(private onStop: () => void, private name: () => string) {}

  async show({ text, point }: Step): Promise<void> {
    const pill = await (this.pill ??= this.openPill())
    if (pill.isDestroyed()) return
    await pill.webContents.executeJavaScript(`t.textContent = ${JSON.stringify(`${this.name()}: ${text}`)}`)
    if (!point) {
      const cursor = await this.cursor
      if (cursor && !cursor.isDestroyed()) await cursor.webContents.executeJavaScript(`c.style.opacity = 0`)
      return
    }
    const cursor = await (this.cursor ??= this.openCursor(point))
    if (cursor.isDestroyed()) return
    cursor.setBounds(screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) }).bounds)
    const at = cursor.getBounds()
    // Waits for the cursor to arrive, so the user sees where the action is about to land.
    await cursor.webContents.executeJavaScript(`(() => {
      const labelEl = c.querySelector('[data-role="label"]')
      if (labelEl) {
        labelEl.textContent = ${JSON.stringify(text)}
        labelEl.style.display = ${text ? "''" : "'none'"}
      }
      c.style.opacity = '1'
      c.style.transform = 'translate(${Math.round(point.x - at.x)}px,${Math.round(point.y - at.y)}px)'
      const ringEl = c.querySelector('[data-role="ring"]')
      return new Promise((done) => setTimeout(() => { ringEl?.animate(${JSON.stringify(AGENT_CURSOR_RING_KEYFRAMES)}, { duration: 500, easing: 'ease-out' }); done() }, 380))
    })()`)
  }

  hide(): void {
    for (const w of [this.pill, this.cursor]) void w?.then((win) => !win.isDestroyed() && win.destroy())
    this.pill = this.cursor = null
  }

  private async openPill(): Promise<BrowserWindow> {
    const area = screen.getPrimaryDisplay().workArea
    const width = Math.min(460, area.width)
    const w = floating({ x: Math.round(area.x + (area.width - width) / 2), y: area.y, width, height: 46 })
    w.webContents.on('will-navigate', (e) => {
      e.preventDefault()
      this.onStop()
    })
    await w.loadURL(page(PILL))
    w.showInactive()
    return w
  }

  private async openCursor(point: { x: number; y: number }): Promise<BrowserWindow> {
    const w = floating(screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) }).bounds)
    w.setIgnoreMouseEvents(true)
    await w.loadURL(page(CURSOR))
    w.showInactive()
    return w
  }
}
