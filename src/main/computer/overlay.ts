/**
 * What the user sees while a chat controls the computer: a pill at the top of the screen with a Stop button, and the agent's own
 * cursor moving to each target. Both are windows of ours, which the agent is refused and window screenshots leave out. The cursor
 * is for show only: it lets every click through, and never takes focus.
 */
import { BrowserWindow, screen, type Rectangle } from 'electron'
import { AGENT_CURSOR_COLOR, AGENT_CURSOR_INNER_HTML, AGENT_CURSOR_RING_KEYFRAMES, AGENT_CURSOR_TRANSITION } from '../agent-cursor'
import type { WindowInfo } from './driver'
import { occluders, type Rect } from './guard'

export interface Step {
  /** What is being done, for the pill and the cursor's label. */
  text: string
  /** Where on screen, in points. Left out when there is no one place, or the target window is not on screen. */
  point?: { x: number; y: number }
  /** Target window id, used to keep occlusion in sync as windows are raised or moved. */
  windowId?: number
  /** Screen-space rects of windows currently in front of the target window. */
  occluders?: Rect[]
}

export const STOP_KEYS = '⌃⌥⌘⎋'

const MASK_POLL_MS = 150

const overlays = new WeakSet<BrowserWindow>()
/** Whether a window is one of these, not the app's own. */
export const isOverlay = (w: BrowserWindow) => overlays.has(w)

const CURSOR = `<body style="margin:0;overflow:hidden">
<svg style="position:fixed;width:0;height:0;overflow:hidden;pointer-events:none">
<defs><mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
<rect id="bg" x="0" y="0" width="100%" height="100%" fill="white"/>
<g id="holes" fill="black"></g>
</mask></defs>
</svg>
<div id=layer style="position:fixed;inset:0;pointer-events:none;mask:url(#m);-webkit-mask:url(#m)">
<div id=c style="position:fixed;left:0;top:0;opacity:0;transition:${AGENT_CURSOR_TRANSITION};pointer-events:none">
${AGENT_CURSOR_INNER_HTML}
</div></div></body>`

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
  private targetWindowId: number | null = null
  private pollTimer: ReturnType<typeof setTimeout> | null = null
  private lastMaskKey = ''

  constructor(private onStop: () => void, private name: () => string, private listWindows?: () => Promise<WindowInfo[]>) {}

  async show({ text, point, windowId, occluders: rects }: Step): Promise<void> {
    const pill = await (this.pill ??= this.openPill())
    if (pill.isDestroyed()) return
    await pill.webContents.executeJavaScript(`t.textContent = ${JSON.stringify(`${this.name()}: ${text}`)}`)
    if (!point) {
      this.stopTracking()
      const cursor = await this.cursor
      if (cursor && !cursor.isDestroyed()) await cursor.webContents.executeJavaScript(`c.style.opacity = 0`)
      return
    }
    const cursor = await (this.cursor ??= this.openCursor(point))
    if (cursor.isDestroyed()) return
    cursor.setBounds(screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) }).bounds)
    const at = cursor.getBounds()
    await this.applyMask(cursor, at, rects ?? [], true)
    if (windowId !== undefined) this.startTracking(windowId)
    else this.stopTracking()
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
    this.stopTracking()
    for (const w of [this.pill, this.cursor]) void w?.then((win) => !win.isDestroyed() && win.destroy())
    this.pill = this.cursor = null
  }

  private startTracking(windowId: number): void {
    this.targetWindowId = windowId
    if (!this.listWindows || this.pollTimer) return
    const tick = async () => {
      this.pollTimer = null
      const wid = this.targetWindowId
      if (wid === null || !this.listWindows || !this.cursor) return
      try {
        const cursor = await this.cursor
        if (!cursor || cursor.isDestroyed() || this.targetWindowId !== wid) return
        const windows = await this.listWindows()
        if (cursor.isDestroyed() || this.targetWindowId !== wid) return
        const target = windows.find((w) => w.windowId === wid)
        await this.applyMask(cursor, cursor.getBounds(), target ? occluders(windows, target) : [], !!target?.onScreen)
      } catch {
        // Best-effort live occlusion refresh; ignore transient driver/window errors.
      } finally {
        if (this.targetWindowId !== null && !this.pollTimer) {
          this.pollTimer = setTimeout(() => void tick(), MASK_POLL_MS)
          this.pollTimer.unref?.()
        }
      }
    }
    this.pollTimer = setTimeout(() => void tick(), MASK_POLL_MS)
    this.pollTimer.unref?.()
  }

  private stopTracking(): void {
    this.targetWindowId = null
    this.lastMaskKey = ''
    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
      this.pollTimer = null
    }
  }

  private async applyMask(cursor: BrowserWindow, at: Rectangle, rects: Rect[], visible: boolean): Promise<void> {
    const local = visible
      ? rects
          .map((r) => ({ x: Math.round(r.x - at.x), y: Math.round(r.y - at.y), w: Math.round(r.width), h: Math.round(r.height) }))
          .filter((r) => r.w > 0 && r.h > 0 && r.x + r.w > 0 && r.y + r.h > 0 && r.x < at.width && r.y < at.height)
      : []
    const key = `${visible ? 1 : 0}:${at.width}x${at.height}:${local.map((r) => `${r.x},${r.y},${r.w},${r.h}`).join(';')}`
    if (key === this.lastMaskKey) return
    this.lastMaskKey = key
    await cursor.webContents.executeJavaScript(`(() => {
      const m = document.getElementById('m')
      const bg = document.getElementById('bg')
      const holes = document.getElementById('holes')
      if (!m || !bg || !holes) return
      m.setAttribute('width', '${at.width}')
      m.setAttribute('height', '${at.height}')
      bg.setAttribute('width', '${at.width}')
      bg.setAttribute('height', '${at.height}')
      bg.setAttribute('fill', '${visible ? 'white' : 'black'}')
      holes.replaceChildren(...${JSON.stringify(local)}.map((r) => {
        const el = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
        const radius = Math.min(10, Math.floor(Math.min(r.w, r.h) / 2))
        el.setAttribute('x', String(r.x))
        el.setAttribute('y', String(r.y))
        el.setAttribute('width', String(r.w))
        el.setAttribute('height', String(r.h))
        el.setAttribute('rx', String(radius))
        el.setAttribute('ry', String(radius))
        return el
      }))
    })()`)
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
